-- Multiple-choice questions.
-- questions.choices: null for free-text, else a jsonb array of 4 or 5 options.
-- questions.subtopic: optional finer label under topic.
-- MC answers (stored and submitted) are strict 1-based ASCII indexes. Free-text
-- grading still goes through public.normalize_answer unchanged.

alter table public.questions
  add column choices jsonb null,
  add column subtopic text null;

alter table public.questions
  add constraint questions_choices_shape
  check (choices is null or (jsonb_typeof(choices) = 'array' and jsonb_array_length(choices) between 4 and 5));

-- Normalize an answer for a question. Free-text (choices null): normalize_answer.
-- MC: exactly one ASCII digit 1..n, no trimming or loose casts; else null.
create or replace function private.normalize_for_question(p_choices jsonb, p_answer text)
returns text language plpgsql immutable set search_path = public, private, pg_temp as $$
begin
  if p_choices is null then
    return public.normalize_answer(p_answer);
  end if;
  if p_answer is null or jsonb_typeof(p_choices) <> 'array' or p_answer !~ '^[1-5]$' then
    return null;
  end if;
  if p_answer::int > jsonb_array_length(p_choices) then
    return null;
  end if;
  return p_answer;
end
$$;

create or replace function private.questions_normalize()
returns trigger language plpgsql security definer set search_path = public, private, pg_temp as $$
begin
  new.answer := private.normalize_for_question(new.choices, new.answer);
  if new.answer is null then
    if new.choices is null then
      raise exception 'invalid_answer_format: answers must be integers or fractions like 3/4';
    else
      raise exception 'invalid_answer_format: multiple-choice answers must be a 1-based option index';
    end if;
  end if;
  new.updated_at := now();
  return new;
end
$$;

-- One attempt per question. Wrong format doesn't use up the attempt.
create or replace function public.submit_answer(p_match uuid, p_slot text, p_answer text)
returns jsonb language plpgsql security definer set search_path = public, private, pg_temp as $$
declare
  uid uuid := private.require_uid();
  m public.matches;
  v_norm text;
  v_q public.questions;
  v_ok boolean;
  v_ms int;
  v_prev_ms int;
  v_min_ms int;
begin
  perform private.player_row(p_match, uid);
  select * into m from matches where id = p_match for update;
  if m.status <> 'active' then return jsonb_build_object('status', 'match_over'); end if;
  if now() < m.started_at then return jsonb_build_object('status', 'not_started'); end if;
  if now() >= m.ends_at then
    perform private.finish_match(p_match, null);
    return jsonb_build_object('status', 'time_up');
  end if;

  select q.* into v_q from match_questions mq join questions q on q.id = mq.question_id
   where mq.match_id = p_match and mq.slot = p_slot;
  if not found then raise exception 'invalid_slot'; end if;

  if exists (select 1 from submissions where match_id = p_match and user_id = uid and slot = p_slot) then
    return jsonb_build_object('status', 'already_answered');
  end if;

  v_norm := private.normalize_for_question(v_q.choices, p_answer);
  if v_norm is null then return jsonb_build_object('status', 'invalid_format'); end if;

  v_ok := v_norm = v_q.answer;
  v_ms := floor(extract(epoch from (now() - m.started_at)) * 1000);
  insert into submissions (match_id, user_id, slot, answer, correct, ms_from_start)
  values (p_match, uid, p_slot, v_norm, v_ok, v_ms);

  -- too-fast check: time since this player's previous answer
  if v_ok then
    select coalesce(max(ms_from_start), 0) into v_prev_ms
      from submissions where match_id = p_match and user_id = uid and slot <> p_slot and ms_from_start <= v_ms;
    v_min_ms := case p_slot when 'A' then 3000 when 'B' then 8000 else 20000 end;
    if v_ms - v_prev_ms < v_min_ms then
      insert into flags (match_id, user_id, reason)
      values (p_match, uid, format('too_fast:%s:%sms', p_slot, v_ms - v_prev_ms));
    end if;
  end if;

  perform private.finish_if_done(p_match);
  return jsonb_build_object('status', 'ok', 'correct', v_ok);
end
$$;

-- Wrong format doesn't use up the question.
create or replace function public.submit_practice_answer(p_answer text)
returns jsonb language plpgsql security definer set search_path = public, private, pg_temp as $$
declare
  uid uuid := private.practice_player();
  st public.practice_state;
  q public.questions;
  v_norm text;
begin
  select * into st from practice_state where user_id = uid for update;
  if st.current_question_id is null then return jsonb_build_object('status', 'no_question'); end if;
  select * into q from questions where id = st.current_question_id;
  v_norm := private.normalize_for_question(q.choices, p_answer);
  if v_norm is null then return jsonb_build_object('status', 'invalid_format'); end if;
  return private.record_practice(st, q, v_norm);
end
$$;

revoke all on function private.normalize_for_question(jsonb, text) from public, anon, authenticated;
grant execute on function private.normalize_for_question(jsonb, text) to service_role;
grant execute on function public.submit_answer(uuid, text, text), public.submit_practice_answer(text) to authenticated;
