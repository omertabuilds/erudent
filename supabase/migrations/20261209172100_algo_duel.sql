-- =====================================================================
-- Algo Duel backend skeleton (T-67). OFF by default.
--
-- Live 1v1 on the same code problem, 20 minutes. Score = hidden tests passed, then time
-- (when your best result was submitted). Its own rating per discipline, not profiles.elo.
--
--   private.settings('algo_duel')   the switch. false = join_code_queue and submit_code refuse
--                                   ('algo_duel_disabled'). Flip it in the SQL editor:
--                                   update private.settings set enabled = true where key = 'algo_duel';
--   discipline_ratings              one rating per (player, discipline). Code starts at 900.
--   code_duels / code_duel_players  the duel and its two players.
--   code_submissions                every Submit. Stored as 'queued'; nothing here runs code.
--   code_queue                      the ranked code queue.
--
-- Judging (T-59 still needed): untrusted code never runs on Supabase or Vercel. A separate judge
-- worker, holding the service_role key, calls
--   code_judge_claim(n)        → up to n queued submissions with their hidden tests (marks them running)
--   code_judge_record(id, …)   → tests passed / total; scores the duel when it's decided
-- Only service_role may call those two. For local development, scripts/code/dev-judge-worker.ts is a
-- worker that runs code with plain python3 on your machine: NOT a sandbox, local Supabase only.
--
-- Problems: ranked duels only pick algo problems that are approved AND in the ranked pool (a person
-- approved them). The seeded bank is all practice-only drafts, so ranked has nothing to pick until
-- Eliam approves some: join_code_queue raises 'no_code_problems'.
--
-- Not here yet: friend code duels, recorded-run (ghost) fallback, keystroke log / paste penalties
-- (T-69), forfeit / disconnect handling, the abandoned-duel sweeper.
-- =====================================================================

insert into private.settings (key, enabled) values ('algo_duel', false)
on conflict (key) do nothing;

create or replace function private.algo_duel_enabled()
returns boolean language sql stable security definer set search_path = public, private, pg_temp as $$
  select coalesce((select enabled from private.settings where key = 'algo_duel'), false);
$$;

-- ---------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------

create table public.discipline_ratings (
  user_id        uuid not null references public.profiles(id) on delete cascade,
  discipline     text not null references public.disciplines(id),
  elo            int  not null default 900,
  matches_played int  not null default 0,
  wins           int  not null default 0,
  losses         int  not null default 0,
  draws          int  not null default 0,
  updated_at     timestamptz not null default now(),
  primary key (user_id, discipline)
);

create table public.code_duels (
  id              uuid primary key default gen_random_uuid(),
  mode            text not null default 'ranked' check (mode in ('ranked')),
  status          text not null default 'active' check (status in ('active','finished','void')),
  problem_id      uuid not null references public.code_problems(id),
  problem_version int  not null,
  tests_total     int  not null check (tests_total > 0),
  avg_elo         int,
  started_at      timestamptz not null,
  ends_at         timestamptz not null,
  finished_at     timestamptz,
  created_at      timestamptz not null default now(),
  foreign key (problem_id, problem_version) references public.code_problem_versions(problem_id, version)
);

create table public.code_duel_players (
  duel_id       uuid not null references public.code_duels(id) on delete cascade,
  user_id       uuid not null references public.profiles(id) on delete cascade,
  elo_before    int  not null,
  elo_after     int,
  -- Best result so far: most tests passed, and when (ms after start) that result was first submitted.
  tests_passed  int  not null default 0,
  best_ms       int,
  submissions   int  not null default 0,
  result        text check (result in ('win','loss','draw')),
  last_seen     timestamptz not null default now(),
  primary key (duel_id, user_id)
);

create table public.code_submissions (
  id            uuid primary key default gen_random_uuid(),
  duel_id       uuid not null references public.code_duels(id) on delete cascade,
  user_id       uuid not null references public.profiles(id) on delete cascade,
  language      text not null default 'python' check (language in ('python')),
  source        text not null check (length(source) between 1 and 20000),
  status        text not null default 'queued' check (status in ('queued','running','judged','error')),
  tests_passed  int,
  tests_total   int,
  ms_from_start int  not null,
  -- Filled by anti-cheat later (T-69): paste count, keystroke log reference, focus losses.
  client_meta   jsonb,
  judge_meta    jsonb,
  claimed_at    timestamptz,
  judged_at     timestamptz,
  created_at    timestamptz not null default now()
);

create table public.code_queue (
  user_id   uuid primary key references public.profiles(id) on delete cascade,
  elo       int not null,
  joined_at timestamptz not null default now(),
  last_poll timestamptz not null default now()
);

create index on public.code_duel_players (user_id);
create index on public.code_submissions (duel_id, user_id, created_at);
create index code_submissions_pending on public.code_submissions (created_at) where status in ('queued','running');

alter table public.discipline_ratings enable row level security;
alter table public.code_duels         enable row level security;
alter table public.code_duel_players  enable row level security;
alter table public.code_submissions   enable row level security;
alter table public.code_queue         enable row level security;

-- Ratings are public, like profiles. Everything else goes through the functions below.
create policy "discipline ratings are public" on public.discipline_ratings for select using (true);

revoke all on public.discipline_ratings, public.code_duels, public.code_duel_players,
              public.code_submissions, public.code_queue
  from public, anon, authenticated;
grant select on public.discipline_ratings to anon, authenticated;
grant all on public.discipline_ratings, public.code_duels, public.code_duel_players,
             public.code_submissions, public.code_queue
  to service_role;

-- ---------------------------------------------------------------------
-- Internal helpers
-- ---------------------------------------------------------------------

-- A player's rating in a discipline, created at 900 on first use.
create or replace function private.discipline_elo(p_uid uuid, p_discipline text)
returns int language plpgsql set search_path = public, private, pg_temp as $$
declare v int;
begin
  insert into discipline_ratings (user_id, discipline) values (p_uid, p_discipline)
  on conflict do nothing;
  select elo into v from discipline_ratings where user_id = p_uid and discipline = p_discipline;
  return v;
end
$$;

-- An approved, ranked algo problem neither player has had in a code duel. Fresh first, then any.
create or replace function private.pick_code_problem(p_users uuid[])
returns public.code_problems language plpgsql set search_path = public, private, pg_temp as $$
declare p public.code_problems;
begin
  select cp.* into p
    from code_problems cp
   where cp.mode = 'algo' and cp.status = 'approved' and cp.pool = 'ranked' and cp.current_version is not null
   order by exists (select 1 from code_duels d join code_duel_players dp on dp.duel_id = d.id
                     where d.problem_id = cp.id and dp.user_id = any (p_users)),
            random()
   limit 1;
  if not found then raise exception 'no_code_problems'; end if;
  return p;
end
$$;

-- Starts a ranked code duel. Countdown 5 s, then 20 minutes.
create or replace function private.create_code_duel(p1 uuid, p2 uuid)
returns uuid language plpgsql set search_path = public, private, pg_temp as $$
declare
  e1 int := private.discipline_elo(p1, 'code');
  e2 int := private.discipline_elo(p2, 'code');
  p public.code_problems := private.pick_code_problem(array[p1, p2]);
  v_total int;
  v_id uuid;
begin
  select count(*) into v_total from code_problem_tests
   where problem_id = p.id and version = p.current_version and visibility = 'hidden';
  if v_total = 0 then raise exception 'code_problem_has_no_hidden_tests'; end if;

  insert into code_duels (problem_id, problem_version, tests_total, avg_elo, started_at, ends_at)
  values (p.id, p.current_version, v_total, round((e1 + e2) / 2.0),
          now() + interval '5 seconds', now() + interval '20 minutes 5 seconds')
  returning id into v_id;
  insert into code_duel_players (duel_id, user_id, elo_before) values (v_id, p1, e1), (v_id, p2, e2);
  return v_id;
end
$$;

-- Scores a duel and moves code ratings. Safe to call more than once.
--   more hidden tests passed wins; equal and > 0: whoever submitted that result first wins;
--   otherwise a draw. Nobody submitted anything: void (no result, no rating change).
create or replace function private.finish_code_duel(p_duel uuid)
returns void language plpgsql set search_path = public, private, pg_temp as $$
declare
  d public.code_duels;
  a public.code_duel_players;
  b public.code_duel_players;
  v_winner uuid;
  v_draw boolean := false;
  p public.code_duel_players;
  opp public.code_duel_players;
  r public.discipline_ratings;
  v_k int;
  v_s numeric;
  v_exp numeric;
  v_new int;
begin
  select * into d from code_duels where id = p_duel for update;
  if d.status <> 'active' then return; end if;

  -- Judge jobs still out are dropped: the duel is decided on what was judged.
  update code_submissions set status = 'error', judge_meta = coalesce(judge_meta, '{}') || '{"reason":"duel_finished"}'
   where duel_id = p_duel and status in ('queued','running');

  if not exists (select 1 from code_submissions where duel_id = p_duel) then
    update code_duels set status = 'void', finished_at = now() where id = p_duel;
    update code_duel_players set elo_after = elo_before where duel_id = p_duel;
    return;
  end if;

  select * into a from code_duel_players where duel_id = p_duel order by user_id limit 1;
  select * into b from code_duel_players where duel_id = p_duel order by user_id offset 1 limit 1;

  if a.tests_passed <> b.tests_passed then
    v_winner := case when a.tests_passed > b.tests_passed then a.user_id else b.user_id end;
  elsif a.tests_passed > 0 and a.best_ms <> b.best_ms then
    v_winner := case when a.best_ms < b.best_ms then a.user_id else b.user_id end;
  else
    v_draw := true;
  end if;

  update code_duel_players
     set result = case when v_draw then 'draw' when user_id = v_winner then 'win' else 'loss' end
   where duel_id = p_duel;

  for p in select * from code_duel_players where duel_id = p_duel loop
    select * into opp from code_duel_players where duel_id = p_duel and user_id <> p.user_id;
    select * into r from discipline_ratings where user_id = p.user_id and discipline = 'code' for update;
    v_k   := case when r.matches_played < 10 then 80 else 20 end;
    v_s   := case when v_draw then 0.5 when p.user_id = v_winner then 1 else 0 end;
    v_exp := 1 / (1 + power(10::numeric, (opp.elo_before - p.elo_before) / 400.0));
    v_new := greatest(100, round(p.elo_before + v_k * (v_s - v_exp)));

    update code_duel_players set elo_after = v_new where duel_id = p_duel and user_id = p.user_id;
    update discipline_ratings
       set elo = v_new,
           matches_played = matches_played + 1,
           wins   = wins   + (case when v_s = 1   then 1 else 0 end),
           losses = losses + (case when v_s = 0   then 1 else 0 end),
           draws  = draws  + (case when v_s = 0.5 then 1 else 0 end),
           updated_at = now()
     where user_id = p.user_id and discipline = 'code';
  end loop;

  -- The problem's own numbers (T-63 moves its rating from these later).
  update code_problems
     set attempts = attempts + 2,
         solves = solves + (select count(*) from code_duel_players where duel_id = p_duel and tests_passed = d.tests_total)
   where id = d.problem_id;

  update code_duels set status = 'finished', finished_at = now() where id = p_duel;
end
$$;

-- Finish when it's decided: time is up and nothing is left to judge (or the 2-minute judging grace
-- has passed), or someone passed every test and nothing submitted earlier is still waiting.
create or replace function private.maybe_finish_code_duel(p_duel uuid)
returns boolean language plpgsql set search_path = public, private, pg_temp as $$
declare
  d public.code_duels;
  v_best int;
begin
  select * into d from code_duels where id = p_duel;
  if d.status <> 'active' then return true; end if;

  select min(best_ms) into v_best from code_duel_players where duel_id = p_duel and tests_passed = d.tests_total;
  if v_best is not null and not exists (
       select 1 from code_submissions
        where duel_id = p_duel and status in ('queued','running') and ms_from_start < v_best) then
    perform private.finish_code_duel(p_duel);
    return true;
  end if;

  if now() >= d.ends_at and (
       now() >= d.ends_at + interval '2 minutes'
       or not exists (select 1 from code_submissions where duel_id = p_duel and status in ('queued','running'))) then
    perform private.finish_code_duel(p_duel);
    return true;
  end if;
  return false;
end
$$;

-- ---------------------------------------------------------------------
-- Player functions
-- ---------------------------------------------------------------------

create or replace function public.join_code_queue()
returns uuid language plpgsql security definer set search_path = public, private, pg_temp as $$
declare
  uid uuid := private.require_uid();
  v_elo int;
  q public.code_queue;
  opp public.code_queue;
  r record;
begin
  if not private.user_has_access(uid) then raise exception 'no_access'; end if;
  if not private.algo_duel_enabled() then raise exception 'algo_duel_disabled'; end if;
  if not exists (select 1 from profiles where id = uid) then raise exception 'no_profile'; end if;

  perform pg_advisory_xact_lock(hashtext('erudent_code_queue'));

  -- Close duels that are over; resume one still in progress.
  for r in select d.id from code_duels d join code_duel_players dp on dp.duel_id = d.id
            where dp.user_id = uid and d.status = 'active' loop
    if not private.maybe_finish_code_duel(r.id) then
      delete from code_queue where user_id = uid;
      return r.id;
    end if;
  end loop;

  v_elo := private.discipline_elo(uid, 'code');
  insert into code_queue (user_id, elo) values (uid, v_elo)
  on conflict (user_id) do update set last_poll = now(), elo = excluded.elo;
  select * into q from code_queue where user_id = uid;

  select * into opp from code_queue o
   where o.user_id <> uid
     and o.last_poll > now() - interval '10 seconds'
     and abs(o.elo - v_elo) <= case when least(o.joined_at, q.joined_at) <= now() - interval '15 seconds'
                                    then 400 else 200 end
   order by abs(o.elo - v_elo), o.joined_at
   limit 1;

  if found then
    delete from code_queue where user_id in (uid, opp.user_id);
    return private.create_code_duel(uid, opp.user_id);
  end if;
  return null;
end
$$;

create or replace function public.leave_code_queue()
returns void language sql security definer set search_path = public, private, pg_temp as $$
  delete from public.code_queue where user_id = private.require_uid();
$$;

-- The duel as one player sees it. The problem (statement + PUBLIC examples) appears once the
-- countdown ends. Never: hidden tests, reference solutions, the opponent's code.
create or replace function public.get_code_duel(p_duel uuid)
returns jsonb language plpgsql security definer set search_path = public, private, pg_temp as $$
declare
  uid uuid := private.require_uid();
  d public.code_duels;
  me public.code_duel_players;
  op public.code_duel_players;
  v public.code_problem_versions;
  p public.code_problems;
begin
  select * into me from code_duel_players where duel_id = p_duel and user_id = uid;
  if not found then raise exception 'not_in_duel'; end if;
  perform private.maybe_finish_code_duel(p_duel);
  update code_duel_players set last_seen = now() where duel_id = p_duel and user_id = uid;

  select * into d from code_duels where id = p_duel;
  select * into me from code_duel_players where duel_id = p_duel and user_id = uid;
  select * into op from code_duel_players where duel_id = p_duel and user_id <> uid;
  select * into p from code_problems where id = d.problem_id;
  select * into v from code_problem_versions where problem_id = d.problem_id and version = d.problem_version;

  return jsonb_build_object(
    'id', d.id,
    'mode', d.mode,
    'status', d.status,
    'server_now', now(),
    'started_at', d.started_at,
    'ends_at', d.ends_at,
    'tests_total', d.tests_total,
    'problem', case when now() < d.started_at then null else jsonb_build_object(
      'title', p.title,
      'difficulty', p.difficulty,
      'statement', v.statement,
      'constraints', to_jsonb(v.constraints),
      'language', v.language,
      'entrypoint', v.entrypoint,
      'params', v.params,
      'starter_code', v.starter_code,
      'examples', coalesce((select jsonb_agg(jsonb_build_object('args', t.args, 'expected', t.expected, 'explanation', t.explanation) order by t.ordinal)
                              from code_problem_tests t
                             where t.problem_id = v.problem_id and t.version = v.version and t.visibility = 'public'), '[]'::jsonb)
    ) end,
    'me', jsonb_build_object(
      'user_id', uid,
      'username', (select username from profiles where id = uid),
      'elo_before', me.elo_before, 'elo_after', me.elo_after,
      'tests_passed', me.tests_passed, 'best_ms', me.best_ms, 'result', me.result,
      'submissions', coalesce((select jsonb_agg(jsonb_build_object(
                        'id', s.id, 'status', s.status, 'tests_passed', s.tests_passed,
                        'tests_total', s.tests_total, 'ms_from_start', s.ms_from_start) order by s.created_at)
                      from code_submissions s where s.duel_id = p_duel and s.user_id = uid), '[]'::jsonb)),
    'opponent', jsonb_build_object(
      'username', (select username from profiles where id = op.user_id),
      'elo_before', op.elo_before, 'elo_after', op.elo_after,
      'tests_passed', op.tests_passed, 'best_ms', op.best_ms, 'submissions', op.submissions,
      'result', op.result)
  );
end
$$;

-- Submit: stores the code as 'queued' for the judge worker. Nothing runs here.
-- One submission waiting at a time per player, at most 30 per duel.
create or replace function public.submit_code(p_duel uuid, p_source text)
returns jsonb language plpgsql security definer set search_path = public, private, pg_temp as $$
declare
  uid uuid := private.require_uid();
  d public.code_duels;
  me public.code_duel_players;
  v_id uuid;
begin
  if not private.algo_duel_enabled() then raise exception 'algo_duel_disabled'; end if;
  select * into me from code_duel_players where duel_id = p_duel and user_id = uid for update;
  if not found then raise exception 'not_in_duel'; end if;
  select * into d from code_duels where id = p_duel;

  if d.status <> 'active' then return jsonb_build_object('status', 'duel_over'); end if;
  if now() < d.started_at then return jsonb_build_object('status', 'not_started'); end if;
  if now() >= d.ends_at then return jsonb_build_object('status', 'time_up'); end if;
  if p_source is null or p_source ~ '^\s*$' or length(p_source) > 20000 then
    return jsonb_build_object('status', 'invalid_source');
  end if;
  if exists (select 1 from code_submissions where duel_id = p_duel and user_id = uid and status in ('queued','running')) then
    return jsonb_build_object('status', 'busy');
  end if;
  if me.submissions >= 30 then return jsonb_build_object('status', 'too_many'); end if;

  insert into code_submissions (duel_id, user_id, source, ms_from_start)
  values (p_duel, uid, p_source, floor(extract(epoch from (now() - d.started_at)) * 1000))
  returning id into v_id;
  update code_duel_players set submissions = submissions + 1 where duel_id = p_duel and user_id = uid;
  return jsonb_build_object('status', 'queued', 'submission_id', v_id);
end
$$;

-- Ask the server to close a duel whose time is up (the client calls it when its clock hits 0).
create or replace function public.finish_code_duel(p_duel uuid)
returns text language plpgsql security definer set search_path = public, private, pg_temp as $$
declare uid uuid := private.require_uid();
begin
  if not exists (select 1 from code_duel_players where duel_id = p_duel and user_id = uid) then
    raise exception 'not_in_duel';
  end if;
  perform private.maybe_finish_code_duel(p_duel);
  return (select status from code_duels where id = p_duel);
end
$$;

-- ---------------------------------------------------------------------
-- Judge worker functions (service_role only)
-- ---------------------------------------------------------------------

-- Hands out up to p_limit queued submissions with everything needed to judge them, oldest first,
-- and marks them running. A job running for over 2 minutes is handed out again.
create or replace function public.code_judge_claim(p_limit int default 5)
returns jsonb language plpgsql security definer set search_path = public, private, pg_temp as $$
declare v_ids uuid[];
begin
  select array_agg(id) into v_ids from (
    select s.id from code_submissions s
     where s.status = 'queued' or (s.status = 'running' and s.claimed_at < now() - interval '2 minutes')
     order by s.created_at
     limit greatest(1, least(p_limit, 50))
     for update skip locked) x;
  if v_ids is null then return '[]'::jsonb; end if;

  update code_submissions set status = 'running', claimed_at = now() where id = any (v_ids);

  return (
    select jsonb_agg(jsonb_build_object(
      'submission_id', s.id,
      'duel_id', s.duel_id,
      'language', s.language,
      'source', s.source,
      'entrypoint', v.entrypoint,
      'compare', v.compare,
      'time_limit_ms', v.time_limit_ms,
      'memory_limit_mb', v.memory_limit_mb,
      'tests', (select jsonb_agg(jsonb_build_object('ordinal', t.ordinal, 'args', t.args, 'expected', t.expected) order by t.ordinal)
                  from code_problem_tests t
                 where t.problem_id = d.problem_id and t.version = d.problem_version and t.visibility = 'hidden')
    ) order by s.created_at)
      from code_submissions s
      join code_duels d on d.id = s.duel_id
      join code_problem_versions v on v.problem_id = d.problem_id and v.version = d.problem_version
     where s.id = any (v_ids));
end
$$;

-- The judge's verdict for one submission. status 'judged' with tests passed / total, or 'error'
-- (the judge itself failed: the submission doesn't count and the player may submit again).
create or replace function public.code_judge_record(p_submission uuid, p_status text, p_passed int, p_total int, p_meta jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = public, private, pg_temp as $$
declare
  s public.code_submissions;
  d public.code_duels;
  me public.code_duel_players;
begin
  if p_status not in ('judged','error') then raise exception 'invalid_status'; end if;
  select * into s from code_submissions where id = p_submission for update;
  if not found then raise exception 'submission_not_found'; end if;
  if s.status <> 'running' then return jsonb_build_object('status', 'ignored'); end if;
  select * into d from code_duels where id = s.duel_id;

  if p_status = 'error' then
    update code_submissions set status = 'error', judged_at = now(), judge_meta = p_meta where id = s.id;
    return jsonb_build_object('status', 'recorded');
  end if;

  if p_total <> d.tests_total or p_passed < 0 or p_passed > p_total then raise exception 'invalid_counts'; end if;

  update code_submissions
     set status = 'judged', tests_passed = p_passed, tests_total = p_total, judged_at = now(), judge_meta = p_meta
   where id = s.id;

  -- Best result: more tests, or the same count submitted earlier.
  select * into me from code_duel_players where duel_id = s.duel_id and user_id = s.user_id for update;
  if d.status = 'active' and (p_passed > me.tests_passed or (p_passed = me.tests_passed and p_passed > 0 and s.ms_from_start < coalesce(me.best_ms, 2147483647))) then
    update code_duel_players set tests_passed = p_passed, best_ms = s.ms_from_start
     where duel_id = s.duel_id and user_id = s.user_id;
  end if;

  perform private.maybe_finish_code_duel(s.duel_id);
  return jsonb_build_object('status', 'recorded');
end
$$;

-- ---------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------

revoke all on function
  private.algo_duel_enabled(),
  private.discipline_elo(uuid, text),
  private.pick_code_problem(uuid[]),
  private.create_code_duel(uuid, uuid),
  private.finish_code_duel(uuid),
  private.maybe_finish_code_duel(uuid),
  public.join_code_queue(),
  public.leave_code_queue(),
  public.get_code_duel(uuid),
  public.submit_code(uuid, text),
  public.finish_code_duel(uuid),
  public.code_judge_claim(int),
  public.code_judge_record(uuid, text, int, int, jsonb)
from public, anon, authenticated;

grant execute on function
  public.join_code_queue(),
  public.leave_code_queue(),
  public.get_code_duel(uuid),
  public.submit_code(uuid, text),
  public.finish_code_duel(uuid)
to authenticated;

grant execute on function
  public.code_judge_claim(int),
  public.code_judge_record(uuid, text, int, int, jsonb)
to service_role;
grant all on function
  private.algo_duel_enabled(),
  private.discipline_elo(uuid, text),
  private.pick_code_problem(uuid[]),
  private.create_code_duel(uuid, uuid),
  private.finish_code_duel(uuid),
  private.maybe_finish_code_duel(uuid)
to service_role;
