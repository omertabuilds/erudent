-- =====================================================================
-- Code problems (T-58)
--
-- The problem bank for the code discipline. Separate from public.questions: a code problem has
-- versions, test suites and a reference solution, not a single normalized answer.
--
--   code_problems           one row per problem. mode (algo | real_world | build), difficulty,
--                           topics, status, pool, and the problem's own rating.
--   code_problem_versions   the content: statement, constraints, signature, starter code,
--                           reference + brute-force solutions, limits, rubric, generator
--                           metadata and the validator's report. Versions are append-only:
--                           an edit is a new version; a version used in a duel is never rewritten.
--   code_problem_tests      the test suite of one version. 'public' tests are the examples a
--                           player sees and can run; 'hidden' tests only ever go to the judge.
--
-- Lifecycle (status), enforced by a trigger:
--
--   draft ──► validated ──► approved ──► retired
--     ▲  ◄──────┘                │           │
--     └──────────────────────────┴───────────┘   (back to draft = a new version is coming)
--
--   validated  needs the current version's validator report to say ok.
--   approved   needs approved_by (a person). Ranked problems are always human-approved.
--   retired    keeps the row (old duels still point at it); nothing new picks it.
--
-- pool: 'practice' (default) or 'ranked'. Ranked requires status 'approved'.
--
-- Nothing here is readable from the browser: no select policies, no grants to anon or
-- authenticated. Duel functions hand out a version's statement and PUBLIC tests only.
-- Hidden tests, reference and brute-force solutions never leave the server.
-- =====================================================================

create table public.code_problems (
  id              uuid primary key default gen_random_uuid(),
  slug            text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(slug) <= 64),
  discipline      text not null default 'code' references public.disciplines(id) check (discipline = 'code'),
  mode            text not null default 'algo' check (mode in ('algo','real_world','build')),
  title           text not null check (length(title) between 1 and 120),
  difficulty      text not null check (difficulty in ('easy','medium','hard')),
  topics          text[] not null default '{}',
  status          text not null default 'draft' check (status in ('draft','validated','approved','retired')),
  pool            text not null default 'practice' check (pool in ('practice','ranked')),
  current_version int,
  -- The problem's own rating (T-63): starts from the difficulty guess, moves with real solves.
  rating          int  not null default 1200,
  attempts        int  not null default 0,
  solves          int  not null default 0,
  approved_by     uuid references auth.users(id),
  approved_at     timestamptz,
  retired_reason  text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint code_problems_ranked_needs_approval check (pool = 'practice' or status = 'approved'),
  constraint code_problems_approved_has_approver check (status <> 'approved' or approved_by is not null)
);

create table public.code_problem_versions (
  problem_id           uuid not null references public.code_problems(id) on delete cascade,
  version              int  not null check (version >= 1),
  language             text not null default 'python' check (language in ('python')),
  statement            text not null,                       -- markdown
  constraints          text[] not null default '{}',        -- shown under the statement
  entrypoint           text not null default 'solve' check (entrypoint ~ '^[A-Za-z_][A-Za-z0-9_]*$'),
  params               jsonb not null default '[]',         -- [{name, type}], for the signature
  returns              text not null default '',
  starter_code         text not null default '',
  reference_solution   text not null,
  brute_force_solution text,
  -- How outputs are compared: {"kind":"exact"} | {"kind":"unordered"} | {"kind":"float","tol":1e-6}
  compare              jsonb not null default '{"kind":"exact"}',
  time_limit_ms        int  not null default 2000 check (time_limit_ms between 100 and 20000),
  memory_limit_mb      int  not null default 256  check (memory_limit_mb between 16 and 2048),
  -- Real-world / build modes: how agents grade beyond tests. Unused by algo.
  rubric               jsonb not null default '{}',
  -- Where it came from: {"source":"human"|"llm", "author", "model", "prompt_hash", "seed", "generated_at"}
  generator            jsonb not null default '{}',
  -- Last validator report: {"ok": bool, "checked_at", "checks": [...]} (scripts/code/validate-problems.ts)
  validation           jsonb,
  content_hash         text,                                -- for dedupe (T-62)
  created_at           timestamptz not null default now(),
  primary key (problem_id, version)
);

create table public.code_problem_tests (
  id          bigint generated always as identity primary key,
  problem_id  uuid not null,
  version     int  not null,
  ordinal     int  not null,
  visibility  text not null check (visibility in ('public','hidden')),
  kind        text not null check (kind in ('example','edge','random','max')),
  name        text not null default '',
  args        jsonb not null,           -- positional arguments for the entrypoint
  expected    jsonb not null,
  explanation text,                     -- examples only
  foreign key (problem_id, version) references public.code_problem_versions(problem_id, version) on delete cascade,
  unique (problem_id, version, ordinal),
  constraint code_problem_tests_examples_public check ((kind = 'example') = (visibility = 'public'))
);

alter table public.code_problems
  add constraint code_problems_current_version_fk
  foreign key (id, current_version) references public.code_problem_versions(problem_id, version)
  deferrable initially deferred;

create index code_problems_pick on public.code_problems (mode, pool, status, difficulty);
create index code_problem_tests_version on public.code_problem_tests (problem_id, version, ordinal);

-- ---------------------------------------------------------------------
-- Lifecycle guard
-- ---------------------------------------------------------------------

create or replace function private.code_problems_guard()
returns trigger language plpgsql set search_path = public, private, pg_temp as $$
declare
  v_ok boolean;
begin
  new.updated_at := now();
  if tg_op = 'INSERT' then
    if new.status <> 'draft' then
      raise exception 'code_problem_must_start_as_draft';
    end if;
    return new;
  end if;

  if new.status is distinct from old.status then
    if not (
         (old.status = 'draft'     and new.status in ('validated','retired'))
      or (old.status = 'validated' and new.status in ('approved','draft','retired'))
      or (old.status = 'approved'  and new.status in ('retired','draft'))
      or (old.status = 'retired'   and new.status = 'draft')
    ) then
      raise exception 'code_problem_bad_transition % -> %', old.status, new.status;
    end if;

    if new.status = 'validated' then
      select coalesce((v.validation ->> 'ok')::boolean, false) into v_ok
        from public.code_problem_versions v
       where v.problem_id = new.id and v.version = new.current_version;
      if not coalesce(v_ok, false) then
        raise exception 'code_problem_not_validated';
      end if;
    end if;

    if new.status = 'approved' then
      new.approved_at := coalesce(new.approved_at, now());
    else
      -- Leaving approved drops the approval and takes the problem out of ranked.
      new.approved_by := null;
      new.approved_at := null;
      new.pool := 'practice';
    end if;
  end if;

  -- A new current version invalidates approval: it has to be validated (and approved) again.
  if new.current_version is distinct from old.current_version and old.status <> 'draft' and new.status = old.status then
    new.status := 'draft';
    new.pool := 'practice';
    new.approved_by := null;
    new.approved_at := null;
  end if;
  return new;
end
$$;

create trigger code_problems_guard
  before insert or update on public.code_problems
  for each row execute function private.code_problems_guard();

-- Versions are append-only once a duel has used them (and nobody should edit them in place anyway:
-- add a version). Validation reports may be written onto a version afterwards.
create or replace function private.code_problem_versions_guard()
returns trigger language plpgsql set search_path = public, private, pg_temp as $$
begin
  if (new.statement, new.reference_solution, new.entrypoint, new.params, new.compare, new.language)
     is distinct from
     (old.statement, old.reference_solution, old.entrypoint, old.params, old.compare, old.language) then
    raise exception 'code_problem_version_is_immutable';
  end if;
  return new;
end
$$;

create trigger code_problem_versions_guard
  before update on public.code_problem_versions
  for each row execute function private.code_problem_versions_guard();

-- ---------------------------------------------------------------------
-- Security: server only.
-- ---------------------------------------------------------------------

alter table public.code_problems         enable row level security;
alter table public.code_problem_versions enable row level security;
alter table public.code_problem_tests    enable row level security;

revoke all on public.code_problems, public.code_problem_versions, public.code_problem_tests
  from public, anon, authenticated;
grant all on public.code_problems, public.code_problem_versions, public.code_problem_tests to service_role;

revoke all on function private.code_problems_guard(), private.code_problem_versions_guard()
  from public, anon, authenticated;
