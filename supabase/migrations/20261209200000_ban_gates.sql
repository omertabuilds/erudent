-- Ban gates
--
-- A player with a ban in force (private.active_ban) can't:
--   * join the ranked queue (join_queue),
--   * create or join a friend duel (create_friend_match, join_friend_match).
-- Each raises 'banned' with DETAIL = the ban's ends_at in UTC ISO form, or 'permanent'.
-- The check is the first statement, before the rate limit, the profile lookup, the queue lock
-- and any insert, so a banned call leaves no queue row and no match.
--
-- A player banned while already queued is skipped by the opponent search, so nobody gets
-- paired with them.
--
-- Banned players are also left off get_leaderboard and get_player_place. They are filtered
-- before row_number(), so places stay dense (1..n). They return once the ban ends or is revoked.
--
--   private.is_banned(user)          server only   True while a ban is in force.
--   private.assert_not_banned(user)  server only   Raises 'banned' while a ban is in force.
--
-- Bodies are the latest versions (core, rate_limit_friend_report, leaderboard) plus the above.

create or replace function private.is_banned(p_user uuid)
returns boolean language sql stable set search_path = public, private, pg_temp as $$
  select (private.active_ban(p_user)).id is not null
$$;

create or replace function private.assert_not_banned(p_user uuid)
returns void language plpgsql set search_path = public, private, pg_temp as $$
declare
  b public.bans;
begin
  b := private.active_ban(p_user);
  if b.id is not null then
    raise exception 'banned'
      using detail = coalesce(to_char(b.ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'permanent');
  end if;
end
$$;

revoke all on function private.is_banned(uuid) from public, anon, authenticated;
revoke all on function private.assert_not_banned(uuid) from public, anon, authenticated;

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
  v_mid uuid;
  r record;
begin
  perform private.assert_not_banned(uid);
  select elo into v_elo from profiles where id = uid;
  if not found then raise exception 'no_profile'; end if;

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

  if q.joined_at <= now() - interval '30 seconds' then
    v_mid := private.create_async_match(uid);
    if v_mid is not null then
      delete from queue where user_id = uid;
      return v_mid;
    end if;
  end if;

  return null;
end
$$;

-- Friend match: creator gets a 6-character code to share.
create or replace function public.create_friend_match()
returns jsonb language plpgsql security definer set search_path = public, private, pg_temp as $$
declare
  uid uuid := private.require_uid();
  v_elo int;
  v_code text;
  v_mid uuid;
  alphabet text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
begin
  perform private.assert_not_banned(uid);
  perform private.rate_limit('friend_match', uid::text, 10, interval '10 minutes');
  select elo into v_elo from profiles where id = uid;
  if not found then raise exception 'no_profile'; end if;
  loop
    v_code := '';
    for i in 1..6 loop
      v_code := v_code || substr(alphabet, 1 + floor(random() * length(alphabet))::int, 1);
    end loop;
    exit when not exists (select 1 from matches where invite_code = v_code);
  end loop;
  insert into matches (mode, status, invite_code) values ('friend', 'waiting', v_code) returning id into v_mid;
  insert into match_players (match_id, user_id, elo_before) values (v_mid, uid, v_elo);
  return jsonb_build_object('match_id', v_mid, 'code', v_code);
end
$$;

create or replace function public.join_friend_match(p_code text)
returns uuid language plpgsql security definer set search_path = public, private, pg_temp as $$
declare
  uid uuid := private.require_uid();
  m public.matches;
  host public.match_players;
  v_elo int;
  v_avg int;
begin
  perform private.assert_not_banned(uid);
  select elo into v_elo from profiles where id = uid;
  if not found then raise exception 'no_profile'; end if;

  select * into m from matches where invite_code = upper(trim(p_code)) and mode = 'friend' for update;
  if not found or m.created_at < now() - interval '1 hour' then raise exception 'invalid_code'; end if;
  if exists (select 1 from match_players where match_id = m.id and user_id = uid) then return m.id; end if;
  if m.status <> 'waiting' then raise exception 'match_full'; end if;

  select * into host from match_players where match_id = m.id limit 1;
  v_avg := round((host.elo_before + v_elo) / 2.0);
  insert into match_players (match_id, user_id, elo_before) values (m.id, uid, v_elo);
  update matches
     set status = 'active', avg_elo = v_avg,
         started_at = now() + interval '5 seconds', ends_at = now() + interval '5 minutes 5 seconds'
   where id = m.id;
  perform private.pick_questions(m.id, public.tier_for_elo(v_avg), array[host.user_id, uid]);
  return m.id;
end
$$;

revoke all on function public.join_queue(), public.create_friend_match(), public.join_friend_match(text)
  from public, anon;
grant execute on function public.join_queue(), public.create_friend_match(), public.join_friend_match(text)
  to authenticated;

create or replace function public.get_leaderboard(p_limit int default 100, p_tier int default null)
returns table(place bigint, username text, elo int, rank text, wins int, losses int, draws int)
language sql stable security definer set search_path = public, private, pg_temp as $$
  with placed as (
    select row_number() over (order by p.elo desc, p.wins desc, p.created_at) as place, p.*
      from public.profiles p
     where p.matches_played >= 10
       and not private.is_banned(p.id)
  )
  select place, username, elo, public.rank_name(elo, matches_played), wins, losses, draws
    from placed
   where p_tier is null or public.tier_for_elo(elo) = p_tier
   order by place
   limit least(greatest(p_limit, 1), 100);
$$;

create or replace function public.get_player_place(p_username text)
returns bigint
language sql stable security definer set search_path = public, private, pg_temp as $$
  select place from (
    select row_number() over (order by p.elo desc, p.wins desc, p.created_at) as place, p.username
      from public.profiles p
     where p.matches_played >= 10
       and not private.is_banned(p.id)
  ) placed
   where lower(username) = lower(p_username);
$$;

revoke execute on function public.get_leaderboard(int, int), public.get_player_place(text) from public;
grant execute on function public.get_leaderboard(int, int), public.get_player_place(text) to anon, authenticated;
