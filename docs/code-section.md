# Code section (v0)

The start of Erudent's second discipline: **Code**. Math is still the only live discipline. Everything
here is off by default and nothing has been applied to any Supabase project.

Design and decisions: `erudent-code-modes` in the brain vault. Tickets: T-58 → T-83.

## Switches (all off)

| Switch | Where | What it does |
| --- | --- | --- |
| `NEXT_PUBLIC_FEATURE_CODE=1` | `.env.local` / Vercel | Shows the code discipline: `/code` and `/code/duel/[id]` stop returning 404. |
| `private.settings('algo_duel')` | database | `join_code_queue` and `submit_code` stop refusing with `algo_duel_disabled`. |
| `ERUDENT_LOCAL_JUDGE=1` | your shell, local only | Lets the local dev judge run Python on your machine. Never on a server. |

Flip the database switch in the SQL editor (after the migrations are applied):

```sql
update private.settings set enabled = true where key = 'algo_duel';
```

## What exists

### 1. Disciplines

- `public.disciplines` table + `src/lib/disciplines.ts`. One row / one line per discipline: `math` (live), `code` (flagged). The medicine branch adds `medicine` the same way.
- `questions.discipline` defaults to `math`. Math duels and practice now explicitly pick math only, so nothing else can leak in.
- Migrations: `20261209120000_disciplines.sql` (same file as the medicine branch), `20261209125100_discipline_code.sql`.
- Merging with the medicine branch: both add a line to `DISCIPLINES`, `FLAGS` and `.env.example` in the same spot. Keep both lines.

### 2. Problem schema (T-58) — `20261209162100_code_problems.sql`

- `code_problems`: slug, mode (`algo` / `real_world` / `build`), difficulty, topics, **status**, **pool**, the problem's own rating, attempts, solves.
- `code_problem_versions`: statement, constraints, signature, starter code, reference + brute-force solutions, compare mode, time/memory limits, rubric, generator metadata, validator report, content hash. Immutable once written (only the validator report can be updated). An edit is a new version.
- `code_problem_tests`: per version, `public` (examples only) or `hidden` (edge / random / max).
- Lifecycle, enforced by a trigger: `draft → validated → approved → retired`. Validated needs a passing validator report on the current version. Approved needs `approved_by` (a person). **Ranked needs approved.** A new current version sends the problem back to draft and out of ranked.
- Nothing is readable from the browser.

### 3. Algo problems + validator (T-66)

Format, one folder per problem in `content/code/algo/<slug>/`:

| File | What |
| --- | --- |
| `problem.json` | metadata, signature, compare mode, limits, constraints, examples, hand-written edge tests, generated-test plan, cross-check size |
| `statement.md` | what the player reads |
| `reference.py` | the intended solution |
| `brute.py` | an obviously correct slow solution, same signature |
| `gen.py` | `generate(rng, size)` → args, for random and max-size tests (seeded, deterministic) |
| `wrong/*.py` | planted wrong solutions; each must fail at least one test |

Types and shape rules: `src/lib/code/problem-format.ts`.

```bash
npm run validate-code                   # every problem
npm run validate-code -- merge-bookings # one problem
VERBOSE=1 npm run validate-code         # every check, not just failures
npm run validate-code -- --bundle out/  # also write the resolved suites (what an importer would load)
```

Checks per problem: spec + minimum suite (≥2 examples, ≥3 edge, ≥3 random, ≥1 max, ≥100 cross-check cases) · reference passes examples and edge tests · brute force agrees with them too (catches a wrong expected value) · generator is deterministic · reference output is stable across two runs · every test, max-size included, runs within the time limit · reference == brute on fresh random inputs · every planted wrong solution fails.

**15 seed problems**, all passing, all `draft` + `practice` (ranked needs Eliam's approval):

| Problem | Difficulty | Topics |
| --- | --- | --- |
| first-overdraft | easy | arrays, prefix sums |
| steady-streak | easy | arrays |
| mirror-words | easy | strings |
| lone-badge | easy | hashing |
| shared-readings | easy | two pointers, sorting |
| run-length-pack | easy | strings |
| smallest-gap | easy | sorting, arrays |
| anagram-family | medium | hashing, strings |
| pairs-to-target | medium | hashing, arrays |
| closest-pair-sum | medium | two pointers, sorting |
| merge-bookings | medium | sorting, intervals |
| even-split | medium | hashing, prefix sums, strings |
| few-kinds-window | medium | two pointers, sliding window, hashing |
| fair-teams | medium | sorting, two pointers, greedy |
| proof-level | medium | sorting, arrays |

The validator already caught one weak suite while seeding (a "wrong" solution that turned out to be a correct variant).

### 4. Algo Duel backend (T-67) — `20261209172100_algo_duel.sql`

- Ranked code queue (`join_code_queue`, `leave_code_queue`), same pairing rules as math (±200, widening to ±400 after 15 s).
- Picks only `approved` + `ranked` algo problems, fresh to both players first. With today's bank (all drafts) ranked raises `no_code_problems`. That's intended.
- 5 s countdown, then **20 minutes**. The problem (statement + public examples) appears when the countdown ends. Hidden tests, reference solutions and the opponent's code never reach the browser.
- `submit_code` only **stores** the code as `queued` (one pending at a time, 30 per duel, 20,000 chars max). Nothing runs in Postgres or Next.
- **Score = hidden tests passed, then time** (when your best result was first submitted). Passing every test ends the duel at once, unless the opponent has an earlier submission still being judged. Time up waits up to 2 minutes for judging, then drops what's left. Nobody submitted: void.
- **Separate code rating** in `discipline_ratings (user_id, discipline)`, starting at 900, same Elo K as math (80 for the first 10, then 20). `profiles.elo` is untouched.
- Judge contract, service_role only: `code_judge_claim(n)` hands out queued jobs with their hidden tests; `code_judge_record(id, status, passed, total, meta)` records the verdict and scores the duel when it's decided.
- TypeScript: `src/lib/code/judge.ts` (`JudgeClient` interface, `scoreRun` — verdicts are computed outside the sandbox — and `UnavailableJudge`, the default), `src/lib/code/algo-duel.ts` (typed RPC wrappers).

### 5. Algo Duel screen (T-68, minimal)

`/code` (Find match) and `/code/duel/[id]` (countdown, problem + examples, plain editor, Submit, your submissions, opponent progress, result). Reuses the math duel's class strings and tokens, no new style: Eliam's UI pass comes after. Paste and drop are blocked in the editor. Not linked from `/play` yet (the "Code · SOON" tab is unchanged).

## What's stubbed

- **The judge sandbox (T-59) does not exist.** In production nothing judges submissions: they stay `queued`, and the duel times out with no judged results. Don't turn `algo_duel` on in prod until T-59 ships.
- `scripts/code/local-judge.ts` + `scripts/code/dev-judge-worker.ts`: a **local development** judge that runs code with plain `python3` on your machine. **Not a sandbox** (no isolation, no memory limit, full file + network access). It refuses unless `ERUDENT_LOCAL_JUDGE=1`, `NODE_ENV` isn't production, and the Supabase URL is localhost. A test makes sure nothing under `src/` imports it or `child_process`.
- No importer yet from `content/code/algo` into the database. The `--bundle` output is the payload shape (`problem`, `version`, `tests`).
- No in-browser "Run" (Pyodide), no real code editor, no keystroke log.
- No friend code duels, no recorded-run fallback, no forfeit/disconnect, no abandoned-duel sweeper.

### Try it locally

```bash
npm run local:start                     # local Supabase (Docker)
# apply migrations locally, then in the local SQL editor:
#   update private.settings set enabled = true where key = 'algo_duel';
#   load a problem + its tests and approve it (status validated → approved, pool 'ranked')
NEXT_PUBLIC_FEATURE_CODE=1 npm run dev
ERUDENT_LOCAL_JUDGE=1 npx tsx --env-file=.env.local scripts/code/dev-judge-worker.ts
```

## Next tickets

1. **T-59 judge sandbox** — the blocker. Isolated runner on its own VM (Piston / Judge0 / Firecracker): CPU, memory and time limits, no network. Implements `JudgeClient`; the worker loop is `dev-judge-worker.ts` with the sandbox in place of `LocalDevJudge`.
2. **Importer** — load validated bundles into `code_problems` / `code_problem_versions` / `code_problem_tests` (service role, dev first), then Eliam reviews and approves the ones he wants in ranked (T-64 review queue).
3. **T-69 code anti-cheat** — keystroke log (`code_submissions.client_meta` is reserved for it), typing-burst and idle-then-perfect flags, paste penalty on the server.
4. **T-68 rest** — Pyodide "Run" on the examples, a proper editor, opponent progress via realtime instead of polling, a "Code" tab on `/play` once Eliam has planned the UI.
5. **T-67 rest** — forfeit + disconnect, abandoned-duel sweeper, friend code duels, ghost fallback when the queue is empty.
6. **T-61 / T-62 / T-63** — run the validator inside the sandbox, dedupe, move problem ratings from real solves.
7. **Practice for code** — the bank is practice-only today, so a solo practice mode is the fastest way to put it in front of players once judging exists.
