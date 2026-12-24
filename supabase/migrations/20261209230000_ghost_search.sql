-- Ghost search
--
-- Three changes to the 30 s ghost fallback in join_queue:
--
--   1. The search runs outside the global queue lock. join_queue reads the caller's queue row
--      without the lock and, once they've waited 30 s, picks a recorded run with
--      private.find_ghost_source before taking pg_advisory_xact_lock(hashtext('erudent_queue')).
--      Under the lock it still pairs live players first. Only when nobody can be paired does it
--      start the async match (private.start_async_match) from the run it picked earlier.
--   2. The scan is capped and indexed. find_ghost_source takes at most 200 candidates, nearest
--      Elo first (then newest), before the seen-question and ranked-pool filters. Two partial
--      indexes back it: match_players (elo_before, match_id) for non-ghost rows, and
--      matches (finished_at desc) for finished, unforfeited ranked/async matches.
--   3. A run with zero answers is never a ghost. The ">= 1 submission" rule that applied to
--      async runs now applies to ranked runs too. Live duels where nobody answered are already
--      'void'; this closes the gap where only the other player answered.
--
--   private.find_ghost_source(uid, elo)              server only   Nearest eligible recorded run.
--   private.start_async_match(uid, elo, src...)      server only   Inserts the async match.
--   private.create_async_match(uid)                  server only   find + start (kept for callers).
--
-- join_queue's body is the ban_gates version plus the above. An empty pool raises nothing:
-- the player stays queued.

create index if not exists match_players_ghost_elo_idx
  on public.match_players (elo_before, match_id) where not is_ghost;

create index if not exists matches_ghost_finished_idx
  on public.matches (finished_at desc)
  where status = 'finished' and mode in ('ranked', 'async') and forfeited_by is null;

create or replace function private.find_ghost_source(p_uid uuid, p_elo int)
returns table(match_id uuid, user_id uuid, elo_before int)
language sql stable set search_path = public, private, pg_temp as $$
  select c.match_id, c.user_id, c.elo_before
    from (
      select m.id as match_id, mp.user_id, mp.elo_before, m.finished_at
        from public.match_players mp
        join public.matches m on m.id = mp.match_id
       where not mp.is_ghost
         and mp.elo_before between p_elo - 400 and p_elo + 400
         and mp.user_id <> p_uid
         and m.status = 'finished' and m.mode in ('ranked', 'async') and m.forfeited_by is null
         and exists (
           select 1 from public.submissions s where s.match_id = m.id and s.user_id = mp.user_id)
       order by abs(mp.elo_before - p_elo), m.finished_at desc
       limit 200
    ) c
   where not exists (
           select 1 from public.match_questions mq
             join public.seen_questions s on s.question_id = mq.question_id and s.user_id = p_uid
            where mq.match_id = c.match_id)
     and not exists (
           select 1 from public.match_questions mq
             join public.questions q on q.id = mq.question_id
            where mq.match_id = c.match_id and (q.pool <> 'ranked' or not q.active))
   order by abs(c.elo_before - p_elo), c.finished_at desc
   limit 1
$$;

create or replace function private.start_async_match(
  p_uid uuid, p_elo int, p_src_match uuid, p_src_user uuid, p_src_elo int)
returns uuid language plpgsql set search_path = public, private, pg_temp as $$
declare
  v_mid uuid;
begin
  insert into public.matches (mode, status, avg_elo, source_match_id, ghost_user_id, started_at, ends_at)
  values ('async', 'active', round((p_elo + p_src_elo) / 2.0), p_src_match, p_src_user,
          now() + interval '5 seconds', now() + interval '5 minutes 5 seconds')
  returning id into v_mid;

  insert into public.match_players (match_id, user_id, elo_before) values (v_mid, p_uid, p_elo);
  insert into public.match_players (match_id, user_id, elo_before, is_ghost) values (v_mid, p_src_user, p_src_elo, true);
  insert into public.match_questions (match_id, slot, question_id, points)
    select v_mid, slot, question_id, points from public.match_questions where match_id = p_src_match;
  return v_mid;
end
$$;

create or replace function private.create_async_match(p_uid uuid)
returns uuid language plpgsql set search_path = public, private, pg_temp as $$
declare
  v_elo int;
  src record;
begin
  select elo into v_elo from public.profiles where id = p_uid;
  select * into src from private.find_ghost_source(p_uid, v_elo);
  if src.match_id is null then return null; end if;
  return private.start_async_match(p_uid, v_elo, src.match_id, src.user_id, src.elo_before);
end
$$;

revoke all on function private.find_ghost_source(uuid, int) from public, anon, authenticated;
revoke all on function private.start_async_match(uuid, int, uuid, uuid, int) from public, anon, authenticated;
revoke all on function private.create_async_match(uuid) from public, anon, authenticated;

-- Ranked queue. Call every ~2s while searching.
-- Returns a match id when matched, or null while still waiting.
-- Matches within 200 Elo, widening to 400 after 15s. After 30s with nobody,
-- starts an async match against a recorded run (if one exists).
create or replace function public.join_queue()
returns uuid language plpgsql security definer set search_path = public, private, pg_temp as $$
declare
  uid uuid := private.require_uid();
  v_elo int;
  q public.queue;
  opp public.queue;
  r record;
  v_src_match uuid;
  v_src_user uuid;
  v_src_elo int;
begin
  perform private.assert_not_banned(uid);
  select elo into v_elo from profiles where id = uid;
  if not found then raise exception 'no_profile'; end if;

  -- pick a ghost before the lock, so the slow scan doesn't hold up everyone else's pairing
  select * into q from queue where user_id = uid;
  if found and q.joined_at <= now() - interval '30 seconds' then
    select g.match_id, g.user_id, g.elo_before into v_src_match, v_src_user, v_src_elo
      from private.find_ghost_source(uid, v_elo) g;
  end if;

  -- one matchmaker at a time keeps pairing simple and race-free
  perform pg_advisory_xact_lock(hashtext('erudent_queue'));

  -- close out any old matches that ran out of time; resume one still in progress
  for r in select m.id, m.ends_at from matches m join match_players mp on mp.match_id = m.id
            where mp.user_id = uid and not mp.is_ghost and m.status = 'active' loop
    if now() >= r.ends_at then
      perform private.finish_match(r.id, null);
    else
      delete from queue where user_id = uid;
      return r.id;
    end if;
  end loop;

  insert into queue (user_id, elo) values (uid, v_elo)
  on conflict (user_id) do update set last_poll = now(), elo = excluded.elo;
  select * into q from queue where user_id = uid;

  select * into opp from queue o
   where o.user_id <> uid
     and o.last_poll > now() - interval '10 seconds'
     and abs(o.elo - v_elo) <= case when least(o.joined_at, q.joined_at) <= now() - interval '15 seconds'
                                    then 400 else 200 end
     and not private.is_banned(o.user_id)
   order by abs(o.elo - v_elo), o.joined_at
   limit 1;

  if found then
    delete from queue where user_id in (uid, opp.user_id);
    return private.create_match('ranked', uid, opp.user_id);
  end if;

  if q.joined_at <= now() - interval '30 seconds' and v_src_match is not null
     and exists (select 1 from queue where user_id = uid) then
    delete from queue where user_id = uid;
    return private.start_async_match(uid, v_elo, v_src_match, v_src_user, v_src_elo);
  end if;

  return null;
end
$$;

revoke all on function public.join_queue(), public.create_friend_match(), public.join_friend_match(text)
  from public, anon;
grant execute on function public.join_queue(), public.create_friend_match(), public.join_friend_match(text)
  to authenticated;
