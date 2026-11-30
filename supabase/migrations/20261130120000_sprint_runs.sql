-- =====================================================================
-- Sprint runs
--
-- Storage for Sprint (src/lib/sprint.ts). No functions and no scoring here.
--
--   sprint_runs      One row per run: seed, settings, score, timing, review status.
--   sprint_answers   One row per answered problem of a run.
--
-- Row level security (RLS), in plain English:
--
--   * RLS means the database itself decides which rows each person may see. With it on,
--     nobody using the app's public key sees any row unless a policy says so.
--   * A signed-in player can read their own runs, and nobody else's.
--   * Answers follow the owner of their run: you can read an answer only if the run it
--     belongs to is yours.
--   * "Read" covers the whole row. The owner can see every column of their run, including
--     reject_reason, client_meta and keylog. Don't store anything there they shouldn't see.
--   * Signed-out visitors can read nothing.
--   * The browser can't write, not even to the player's own run: it is only granted select,
--     and there are no insert, update or delete policies. Otherwise a player could
--     type in their own score.
--   * Server code writes with service_role, which bypasses RLS. That key never reaches the
--     browser, and server code must check who it's acting for, because RLS won't.
--
-- For erudent-dev. Must not be pushed to prod as part of this ticket.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------

create table public.sprint_runs (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references public.profiles(id) on delete cascade,
  seed          text not null,
  settings      jsonb not null,                        -- SprintSettings
  preset        text not null check (preset in ('zetamac', 'custom')),
  score         int  not null default 0 check (score >= 0),
  duration_sec  int  not null check (duration_sec between 30 and 600),  -- same limits as src/lib/sprint.ts
  started_at    timestamptz not null default now(),
  submitted_at  timestamptz,                           -- null until submitted
  status        text not null default 'pending' check (status in ('pending', 'verified', 'rejected')),
  reject_reason text,
  client_meta   jsonb not null default '{}'::jsonb,    -- {tab_switches, paste_attempts, user_agent}
  keylog        jsonb not null default '[]'::jsonb     -- [{t_ms, key}]
);

create table public.sprint_answers (
  run_id        uuid not null references public.sprint_runs(id) on delete cascade,
  problem_index int  not null check (problem_index >= 0),
  typed_value   text,
  correct       boolean not null,
  t_ms          int  not null check (t_ms >= 0),
  primary key (run_id, problem_index)
);

create index on public.sprint_runs (user_id, submitted_at desc);   -- history
create index on public.sprint_runs (user_id, preset, score desc);  -- best score per preset

alter table public.sprint_runs    enable row level security;
alter table public.sprint_answers enable row level security;

-- ---------------------------------------------------------------------
-- Policies. Read only: server code writes with service_role.
-- ---------------------------------------------------------------------

create policy "sprint runs: read own" on public.sprint_runs for select to authenticated
  using (user_id = auth.uid());

create policy "sprint answers: read own" on public.sprint_answers for select to authenticated
  using (exists (select 1 from public.sprint_runs r
                  where r.id = sprint_answers.run_id and r.user_id = auth.uid()));

-- ---------------------------------------------------------------------
-- Grants. New tables are open by default, so close them first.
-- ---------------------------------------------------------------------

revoke all on public.sprint_runs, public.sprint_answers from public, anon, authenticated;
grant all on public.sprint_runs, public.sprint_answers to service_role;
grant select on public.sprint_runs, public.sprint_answers to authenticated;
