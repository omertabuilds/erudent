-- Rate limit friend matches and player reports; de-duplicate player reports
--
-- create_friend_match and report_player had no limit, so one account could flood matches
-- (and invite codes) or reports. Both now go through private.rate_limit:
--   create_friend_match: 10 per player per 10 minutes.
--   report_player:       10 new reports per player per hour.
--
-- A repeat player report by the same reporter on the same match (whatever the reason) is a quiet
-- no-op that keeps the first row. The check runs before the rate limit, so repeat taps use no
-- quota. Validation (not_participant, no_opponent) still runs first.
--
-- A function-level check instead of a unique index so existing duplicate rows don't block the
-- migration. The advisory lock serializes concurrent identical calls (double tap, two tabs).
-- Bodies are 20261105000000_core's plus the above. Grants carry over with create or replace.

create or replace function public.create_friend_match()
returns jsonb language plpgsql security definer set search_path = public, private, pg_temp as $$
declare
  uid uuid := private.require_uid();
  v_elo int;
  v_code text;
  v_mid uuid;
  alphabet text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
begin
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

create or replace function public.report_player(p_match uuid, p_reason text)
returns void language plpgsql security definer set search_path = public, private, pg_temp as $$
declare uid uuid := private.require_uid(); v_opp uuid;
begin
  perform private.player_row(p_match, uid);
  select user_id into v_opp from match_players where match_id = p_match and user_id <> uid and not is_ghost;
  if v_opp is null then raise exception 'no_opponent'; end if;
  perform pg_advisory_xact_lock(hashtext('report_player:' || uid || ':' || p_match));
  if exists (select 1 from reports where reporter_id = uid and match_id = p_match and kind = 'player') then
    return;
  end if;
  perform private.rate_limit('report_player', uid::text, 10, interval '1 hour');
  insert into reports (reporter_id, match_id, kind, reported_user_id, reason)
  values (uid, p_match, 'player', v_opp, left(coalesce(p_reason, ''), 500));
end
$$;
