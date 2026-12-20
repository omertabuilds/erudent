-- Friend match guard: nobody plays a ranked and a friend duel at once.
--
-- join_friend_match now:
--   1. refuses a caller who is already in another active match (public.my_active_match():
--      a non-ghost seat in a match with status 'active' and ends_at > now()) with
--      'already_in_match'. Rejoining the same friend match still returns its id first.
--   2. removes the caller from the ranked queue when the join succeeds. Every refusal
--      (banned, no_profile, invalid_code, match_full, already_in_match) raises before the
--      delete, so a refused join leaves the queue row intact.
-- The body is otherwise an exact copy of 20261209200000_ban_gates.sql.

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
  if public.my_active_match() is not null then raise exception 'already_in_match'; end if;

  select * into host from match_players where match_id = m.id limit 1;
  v_avg := round((host.elo_before + v_elo) / 2.0);
  delete from queue where user_id = uid;
  insert into match_players (match_id, user_id, elo_before) values (m.id, uid, v_elo);
  update matches
     set status = 'active', avg_elo = v_avg,
         started_at = now() + interval '5 seconds', ends_at = now() + interval '5 minutes 5 seconds'
   where id = m.id;
  perform private.pick_questions(m.id, public.tier_for_elo(v_avg), array[host.user_id, uid]);
  return m.id;
end
$$;

revoke all on function public.join_friend_match(text) from public, anon;
grant execute on function public.join_friend_match(text) to authenticated;
