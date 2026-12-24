-- Multiple-choice options for duels and practice
--
--   get_match(match)                    player   Each MC question now carries `choices`: its options,
--                                                in stored order, so both players see the same list on
--                                                every call. Free-text questions are unchanged.
--   next_practice_question(tier,min,max) player  An MC question carries `choices` the same way.
--                                                Free-text questions get no `choices` key.
--
-- Rule: only the options are added. The answer index, the solution and anything else that reveals
-- the answer are never copied here. get_match still adds answer/solution/question_id only once the
-- match is finished (unchanged gating in private.get_match_base); practice never returns them.

-- ---------------------------------------------------------------------
-- Practice: the 20261117120000 body becomes the private base; the public wrapper adds choices.
-- ---------------------------------------------------------------------
alter function public.next_practice_question(int, int, int) rename to next_practice_question_base;
alter function public.next_practice_question_base(int, int, int) set schema private;
revoke all on function private.next_practice_question_base(int, int, int) from public, anon, authenticated;

create function public.next_practice_question(p_tier int default null, p_min int default null, p_max int default null)
returns jsonb language plpgsql security definer set search_path = public, private, pg_temp as $$
declare
  v jsonb;
  v_choices jsonb;
begin
  -- Errors (invalid_tier, invalid_range, no_questions_for_tier) pass through unchanged.
  v := private.next_practice_question_base(p_tier, p_min, p_max);
  select q.choices into v_choices from questions q where q.id = (v ->> 'question_id')::uuid;
  if jsonb_typeof(v_choices) = 'array' and jsonb_array_length(v_choices) > 0 then
    v := v || jsonb_build_object('choices', v_choices);
  end if;
  return v;
end
$$;

revoke all on function public.next_practice_question(int, int, int) from public, anon, authenticated;
grant execute on function public.next_practice_question(int, int, int) to authenticated;

-- ---------------------------------------------------------------------
-- Duels: same wrapper as 20261121120000_opponent_last_seen, plus choices on MC questions.
-- ---------------------------------------------------------------------
create or replace function public.get_match(p_match uuid)
returns jsonb language plpgsql security definer set search_path = public, private, pg_temp as $$
declare
  v jsonb := private.get_match_base(p_match); -- raises not_participant for outsiders
  uid uuid := auth.uid();
  m public.matches;
  opp public.match_players;
  v_opp uuid;
  v_elapsed_ms bigint;
  v_answers jsonb;
  v_solved_at jsonb;
  v_questions jsonb;
begin
  select * into m from matches where id = p_match;
  select * into opp from match_players where match_id = p_match and user_id <> uid;
  v_opp := opp.user_id;
  v_elapsed_ms := case when m.started_at is null then 0
                       else greatest(0, floor(extract(epoch from (now() - m.started_at)) * 1000)) end;

  select coalesce(jsonb_agg(jsonb_build_object('slot', s.slot, 'answer', s.answer, 'correct', s.correct,
                                               'answered_at', s.submitted_at) order by s.slot), '[]')
    into v_answers
    from submissions s where s.match_id = p_match and s.user_id = uid;

  if m.mode = 'async' then
    select coalesce(jsonb_object_agg(s.slot, m.started_at + make_interval(secs => s.ms_from_start / 1000.0)), '{}')
      into v_solved_at
      from submissions s
     where s.match_id = m.source_match_id and s.user_id = m.ghost_user_id and s.correct
       and (m.status = 'finished' or s.ms_from_start <= v_elapsed_ms);
  else
    select coalesce(jsonb_object_agg(s.slot, s.submitted_at), '{}')
      into v_solved_at
      from submissions s
     where s.match_id = p_match and s.user_id = v_opp and s.correct;
  end if;

  v := v || jsonb_build_object('resigned', m.resigned);
  v := jsonb_set(v, '{me}', (v -> 'me') || jsonb_build_object('answers', v_answers) || coalesce(private.player_card(uid), '{}'));
  if jsonb_typeof(v -> 'opponent') = 'object' then
    v := jsonb_set(v, '{opponent}',
                   (v -> 'opponent')
                   || jsonb_build_object('solved_at', v_solved_at,
                                         'last_seen', case when m.mode = 'async' or opp.is_ghost then null
                                                           else greatest(opp.last_seen, m.started_at) end)
                   || coalesce(private.player_card(v_opp), '{}'));
  end if;

  -- Choices only (stored order). Never q.answer, q.solution or any flag. Left joins keep every slot;
  -- an empty list (before the start) is left as [] untouched.
  if jsonb_typeof(v -> 'questions') = 'array' and jsonb_array_length(v -> 'questions') > 0 then
    select jsonb_agg(e.q || case when q.choices is not null then jsonb_build_object('choices', q.choices)
                                 else '{}'::jsonb end
                     order by e.q ->> 'slot')
      into v_questions
      from jsonb_array_elements(v -> 'questions') as e(q)
      left join match_questions mq on mq.match_id = p_match and mq.slot = e.q ->> 'slot'
      left join questions q on q.id = mq.question_id;
    v := jsonb_set(v, '{questions}', coalesce(v_questions, v -> 'questions'));
  end if;
  return v;
end
$$;

revoke all on function public.get_match(uuid) from public, anon, authenticated;
grant execute on function public.get_match(uuid) to authenticated;
grant execute on function public.get_match(uuid) to service_role;
