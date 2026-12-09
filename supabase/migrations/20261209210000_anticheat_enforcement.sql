-- =====================================================================
-- Anti-cheat enforcement (server side)
--
--   focus_event(match, slot)    signed in   A tab switch during a ranked or async match.
--                                           Strikes 1 and 2 warn. Strike 3 forfeits the whole
--                                           match (Elo moves) and records a 'tab_forfeit' flag.
--   report_paste(match, slot)   signed in   A paste into an answer box. Locks that slot as an
--                                           incorrect answer and records a 'paste' flag.
--
-- Rules:
--
--   * Friend matches, matches that aren't active, and calls before the start or after the end
--     are ignored, so a repeat call after a forfeit adds no flag and moves no Elo.
--   * Both functions lock the match row (for update) first, so a concurrent strike, paste,
--     submit_answer or finish_match can't finish the match twice or apply Elo twice.
--   * A paste on a slot that already has an answer changes nothing and adds no flag.
--   * Flags go through private.add_cheat_flag, so they count toward bans (3/6/9).
-- =====================================================================

create or replace function public.focus_event(p_match uuid, p_slot text)
returns jsonb language plpgsql security definer set search_path = public, private, pg_temp as $$
declare
  uid uuid := private.require_uid();
  m public.matches;
  v_strikes int;
begin
  perform private.player_row(p_match, uid);
  select * into m from matches where id = p_match for update;
  if m.mode = 'friend' or m.status <> 'active' or now() < m.started_at or now() >= m.ends_at then
    return jsonb_build_object('status', 'ignored');
  end if;

  update match_players set focus_strikes = focus_strikes + 1
   where match_id = p_match and user_id = uid
  returning focus_strikes into v_strikes;

  if v_strikes < 3 then
    return jsonb_build_object('status', 'warning', 'strikes', v_strikes);
  end if;

  perform private.add_cheat_flag(uid, p_match, case when p_slot in ('A','B','C') then p_slot end, 'tab_forfeit');
  perform private.finish_match(p_match, uid);
  return jsonb_build_object('status', 'forfeited', 'strikes', v_strikes);
end
$$;

create or replace function public.report_paste(p_match uuid, p_slot text)
returns jsonb language plpgsql security definer set search_path = public, private, pg_temp as $$
declare
  uid uuid := private.require_uid();
  m public.matches;
begin
  perform private.player_row(p_match, uid);
  select * into m from matches where id = p_match for update;
  if m.mode = 'friend' or m.status <> 'active' or now() < m.started_at or now() >= m.ends_at then
    return jsonb_build_object('status', 'ignored');
  end if;

  if not exists (select 1 from match_questions where match_id = p_match and slot = p_slot) then
    raise exception 'invalid_slot';
  end if;

  if exists (select 1 from submissions where match_id = p_match and user_id = uid and slot = p_slot) then
    return jsonb_build_object('status', 'already_answered');
  end if;

  insert into submissions (match_id, user_id, slot, answer, correct, ms_from_start)
  values (p_match, uid, p_slot, null, false, floor(extract(epoch from (now() - m.started_at)) * 1000));

  perform private.add_cheat_flag(uid, p_match, p_slot, 'paste');
  perform private.finish_if_done(p_match);
  return jsonb_build_object('status', 'locked', 'slot', p_slot);
end
$$;

revoke all on function public.focus_event(uuid, text) from public, anon;
grant execute on function public.focus_event(uuid, text) to authenticated;

revoke all on function public.report_paste(uuid, text) from public, anon, authenticated;
grant execute on function public.report_paste(uuid, text) to authenticated;
