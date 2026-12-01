-- =====================================================================
-- Sprint: when a run ended, and what each answered problem was
--
--   sprint_runs.ended_at     When the run left pending.
--   sprint_runs.status       Can now also be 'expired'.
--   sprint_answers.op        The problem's operation.
--   sprint_answers.display   The problem's text as the player saw it.
--
-- All three columns are optional and existing rows keep them null.
--
-- Access doesn't change. Policies and grants cover the whole table, so the owner can read the
-- new columns, nobody else can, and the browser still can't write.
--
-- For erudent-dev. Must not be pushed to prod as part of this ticket.
-- =====================================================================

-- Set by whichever server code moves a run out of pending (verified, rejected or expired).
-- Null while pending.
alter table public.sprint_runs add column ended_at timestamptz;

alter table public.sprint_runs drop constraint sprint_runs_status_check;
alter table public.sprint_runs add constraint sprint_runs_status_check
  check (status in ('pending', 'verified', 'rejected', 'expired'));

alter table public.sprint_answers
  add column op      text check (op in ('add', 'sub', 'mul', 'div')),  -- SprintOp in src/lib/sprint.ts
  add column display text;

create index on public.sprint_runs (user_id, ended_at desc, id desc);  -- history
