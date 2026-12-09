-- =====================================================================
-- Multiple-choice questions (medicine first)
--
--   choices   jsonb array of 4–5 option strings, or null for a typed-answer question (math).
--   answer    for multiple choice: the 1-based index of the single best option, e.g. '3'.
--             That's an integer, so the existing normalize_answer trigger, submit_answer and
--             record_practice compare it unchanged — the client just submits the index.
--   subtopic  finer topic under `topic` (e.g. Physiology → Renal). Optional; mastery is per topic.
--
-- Medicine questions must be multiple choice.
--
-- Not done here (see docs/medicine-section.md): returning `choices` from next_practice_question /
-- get_match, and discipline-aware practice + queues. Until then medicine questions are stored
-- but never served.
-- =====================================================================

alter table public.questions
  add column if not exists choices  jsonb,
  add column if not exists subtopic text;

alter table public.questions drop constraint if exists questions_choices_shape;
alter table public.questions add constraint questions_choices_shape check (
  case
    when choices is null then true
    when jsonb_typeof(choices) <> 'array' then false
    when jsonb_array_length(choices) not between 4 and 5 then false
    when jsonb_path_exists(choices, '$[*] ? (@.type() != "string" || @ == "")') then false
    when answer !~ '^[1-5]$' then false
    else answer::int <= jsonb_array_length(choices)
  end
);

alter table public.questions drop constraint if exists questions_medicine_is_multiple_choice;
alter table public.questions add constraint questions_medicine_is_multiple_choice
  check (discipline <> 'medicine' or choices is not null);
