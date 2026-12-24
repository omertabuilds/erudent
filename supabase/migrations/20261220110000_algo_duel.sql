-- =====================================================================
-- Algo Duel: database layer
--
--   private.settings('algo_duel')       false → both judge RPCs refuse with 'algo_duel_disabled'
--   public.discipline_ratings           per-discipline ratings (start 900), apart from math Elo
--   public.algo_matches                 20-minute code duels between two players
--   public.algo_submissions             one row per judged attempt; the time is submitted_at (claim time)
--
--   code_judge_claim(match, user)              server only   Opens a pending submission for a player of a
--                                                           live match. Returns its id. Errors:
--                                                           algo_duel_disabled, match_not_found,
--                                                           match_not_active.
--   code_judge_record(submission, passed,      server only   Saves a hidden-test result. Once the match is
--                     total)                                past ends_at with nothing pending, finishes it.
--                                                           Returns {submission, match_finished}. Errors:
--                                                           algo_duel_disabled, invalid_result,
--                                                           submission_not_found, submission_already_judged.
--
-- Scoring: more hidden tests passed wins; on equal (> 0) best, the earlier submission that reached it wins;
-- otherwise a draw. Only discipline_ratings('code') moves (Elo, K = 32). The math rating on profiles is never
-- read or written. No code runs in Postgres: an external judge runs the tests and reports the counts.
--
-- Only service_role may execute the RPCs (refused by grants for anon/authenticated). Security definer skips
-- row level security and p_user is trusted, so the server must verify who the caller is before passing it.
--
-- Locking order: the match row in claim; the submission then its match in record.
-- =====================================================================

insert into private.settings (key, enabled) values ('algo_duel', false);

create function private.algo_duel_enabled()
returns boolean language sql stable security definer set search_path = public, private, pg_temp as $$
  select coalesce((select enabled from private.settings where key = 'algo_duel'), false)
$$;

revoke all on function private.algo_duel_enabled() from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- Ratings per discipline
-- ---------------------------------------------------------------------

create table public.discipline_ratings (
  user_id uuid not null references public.profiles(id) on delete cascade,
  discipline text not null references public.disciplines(id),
  rating int not null default 900,
  games int not null default 0,
  updated_at timestamptz not null default now(),
  primary key (user_id, discipline)
);

alter table public.discipline_ratings enable row level security;

create policy "discipline ratings are readable" on public.discipline_ratings for select to authenticated using (true);

revoke all on public.discipline_ratings from public, anon, authenticated;
grant all on public.discipline_ratings to service_role;
grant select on public.discipline_ratings to authenticated;

-- ---------------------------------------------------------------------
-- Matches and submissions (service_role only)
-- ---------------------------------------------------------------------

create table public.algo_matches (
  id uuid primary key default gen_random_uuid(),
  problem_id uuid null references public.code_problems(id),
  player_a uuid not null references public.profiles(id) on delete cascade,
  player_b uuid not null references public.profiles(id) on delete cascade,
  status text not null default 'active' check (status in ('active', 'finished')),
  started_at timestamptz not null default now(),
  ends_at timestamptz not null default now() + interval '20 minutes',
  winner uuid null references public.profiles(id),
  finished_at timestamptz null,
  check (player_a <> player_b)
);

alter table public.algo_matches enable row level security;

revoke all on public.algo_matches from public, anon, authenticated;
grant all on public.algo_matches to service_role;

create table public.algo_submissions (
  id uuid primary key default gen_random_uuid(),
  match_id uuid not null references public.algo_matches(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  submitted_at timestamptz not null default now(),
  tests_passed int null,
  tests_total int null,
  judged_at timestamptz null
);

create index algo_submissions_match_id_idx on public.algo_submissions (match_id);

alter table public.algo_submissions enable row level security;

revoke all on public.algo_submissions from public, anon, authenticated;
grant all on public.algo_submissions to service_role;

-- ---------------------------------------------------------------------
-- Finish helper
-- ---------------------------------------------------------------------

create function private.algo_finish_match(p_match uuid)
returns void language plpgsql security definer set search_path = public, private, pg_temp as $$
declare
  v_a uuid;
  v_b uuid;
  v_best_a int;
  v_best_b int;
  v_at_a timestamptz;
  v_at_b timestamptz;
  v_winner uuid;
  v_score_a numeric;
  v_ra int;
  v_rb int;
  v_exp_a double precision;
  v_exp_b double precision;
begin
  select player_a, player_b into v_a, v_b from algo_matches where id = p_match for update;
  if not found then return; end if;

  select coalesce(max(tests_passed), 0) into v_best_a
    from algo_submissions where match_id = p_match and user_id = v_a and judged_at is not null;
  select coalesce(max(tests_passed), 0) into v_best_b
    from algo_submissions where match_id = p_match and user_id = v_b and judged_at is not null;

  if v_best_a > 0 then
    select min(submitted_at) into v_at_a from algo_submissions
     where match_id = p_match and user_id = v_a and judged_at is not null and tests_passed = v_best_a;
  end if;
  if v_best_b > 0 then
    select min(submitted_at) into v_at_b from algo_submissions
     where match_id = p_match and user_id = v_b and judged_at is not null and tests_passed = v_best_b;
  end if;

  if v_best_a > v_best_b then
    v_winner := v_a;
  elsif v_best_b > v_best_a then
    v_winner := v_b;
  elsif v_best_a > 0 and v_at_a < v_at_b then
    v_winner := v_a;
  elsif v_best_a > 0 and v_at_b < v_at_a then
    v_winner := v_b;
  else
    v_winner := null;
  end if;

  update algo_matches set status = 'finished', winner = v_winner, finished_at = now() where id = p_match;

  insert into discipline_ratings (user_id, discipline) values (v_a, 'code'), (v_b, 'code')
  on conflict do nothing;

  -- Lock both rating rows in a fixed order.
  perform 1 from discipline_ratings
   where discipline = 'code' and user_id in (v_a, v_b) order by user_id for update;
  select rating into v_ra from discipline_ratings where user_id = v_a and discipline = 'code';
  select rating into v_rb from discipline_ratings where user_id = v_b and discipline = 'code';

  v_score_a := case when v_winner = v_a then 1 when v_winner = v_b then 0 else 0.5 end;
  v_exp_a := 1 / (1 + power(10::double precision, (v_rb - v_ra) / 400.0));
  v_exp_b := 1 / (1 + power(10::double precision, (v_ra - v_rb) / 400.0));

  update discipline_ratings
     set rating = round(v_ra + 32 * (v_score_a - v_exp_a))::int, games = games + 1, updated_at = now()
   where user_id = v_a and discipline = 'code';
  update discipline_ratings
     set rating = round(v_rb + 32 * ((1 - v_score_a) - v_exp_b))::int, games = games + 1, updated_at = now()
   where user_id = v_b and discipline = 'code';
end
$$;

revoke all on function private.algo_finish_match(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- Judge RPCs
-- ---------------------------------------------------------------------

create function public.code_judge_claim(p_match uuid, p_user uuid)
returns uuid language plpgsql security definer set search_path = public, private, pg_temp as $$
declare
  v_match algo_matches%rowtype;
  v_id uuid;
begin
  if not private.algo_duel_enabled() then raise exception 'algo_duel_disabled'; end if;

  select * into v_match from algo_matches where id = p_match for update;
  if not found or p_user is null or p_user not in (v_match.player_a, v_match.player_b) then
    raise exception 'match_not_found';
  end if;

  if v_match.status <> 'active' or now() >= v_match.ends_at then
    raise exception 'match_not_active';
  end if;

  insert into algo_submissions (match_id, user_id) values (p_match, p_user) returning id into v_id;
  return v_id;
end
$$;

create function public.code_judge_record(p_submission uuid, p_passed int, p_total int)
returns jsonb language plpgsql security definer set search_path = public, private, pg_temp as $$
declare
  v_sub algo_submissions%rowtype;
  v_match algo_matches%rowtype;
  v_finished boolean := false;
begin
  if not private.algo_duel_enabled() then raise exception 'algo_duel_disabled'; end if;

  if not coalesce(p_total > 0 and p_passed >= 0 and p_passed <= p_total, false) then
    raise exception 'invalid_result';
  end if;

  select * into v_sub from algo_submissions where id = p_submission for update;
  if not found then raise exception 'submission_not_found'; end if;

  select * into v_match from algo_matches where id = v_sub.match_id for update;

  if v_sub.judged_at is not null then raise exception 'submission_already_judged'; end if;

  update algo_submissions
     set tests_passed = p_passed, tests_total = p_total, judged_at = now()
   where id = p_submission;

  if v_match.status = 'active' and now() >= v_match.ends_at
     and not exists (select 1 from algo_submissions where match_id = v_match.id and judged_at is null) then
    perform private.algo_finish_match(v_match.id);
    v_finished := true;
  end if;

  return jsonb_build_object('submission', p_submission, 'match_finished', v_finished);
end
$$;

revoke all on function public.code_judge_claim(uuid, uuid) from public, anon, authenticated;
revoke all on function public.code_judge_record(uuid, int, int) from public, anon, authenticated;
grant execute on function public.code_judge_claim(uuid, uuid) to service_role;
grant execute on function public.code_judge_record(uuid, int, int) to service_role;
