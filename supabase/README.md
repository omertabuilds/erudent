# supabase/

Database changes live here as SQL migration files, one per change, named with a timestamp:

```
supabase/migrations/20261111000000_initial_schema.sql
```

Only Eliam writes migrations for now. The rules that matter:

- **Answers never reach the browser.** Question answers and solutions are only readable by server code.
- **Scoring and timing run on the server.** The browser only sends answers and shows results.
- **Every table has row level security turned on.**

## How the game database works

The browser can read **profiles**, plus the signed-in player's **own sprint runs and
answers**, and nothing else. Everything else goes through functions (RPCs) in `migrations/20261105000000_core.sql`. Wrappers for each live in
`src/lib/erudent.ts`.

| Function | Who | What it does |
| --- | --- | --- |
| `create_profile(username, birth_date)` | signed in | Makes your profile. Blocks under 13. Birth date is checked, not saved. |
| `join_queue()` | signed in | Call every ~2s. Returns a match id once matched, else null. ±200 Elo, ±400 after 15s, recorded run after 30s. |
| `leave_queue()` | signed in | Stop searching. |
| `create_friend_match()` / `join_friend_match(code)` | signed in | 6-letter codes, unranked. Invite link: `/join/CODE`. |
| `get_match(id)` | players | Everything the match screen needs. Prompts after start, answers after finish. |
| `submit_answer(id, slot, answer)` | players | One try per question. Integers or fractions only. |
| `focus_event(id, slot)` | players | Tab switch. 1st = warning, 2nd = lose that question + flag. Ranked only. |
| `heartbeat(id)` / `claim_forfeit(id)` | players | Every 5s. Silent for 30s = forfeit. |
| `finish_match(id)` | players | Closes the match when time's up. Safe to call twice. |
| `my_active_match()` | signed in | Resume a match after closing the tab. |
| `report_question` / `report_player` | players | Saved to `reports` for review. |
| `get_leaderboard(limit)` | anyone | Players with 10+ matches, by Elo. |
| `get_profile(username)` | anyone | One profile, any case. For `/u/[username]`. |
| `get_recent_matches(username)` | anyone | Last 10 finished duels, any case. For profile pages. |
| `check_username(username)` | signed in | Null if allowed and free, else the reason (`username_taken`, `username_blocked`…). |
| `rename_username(username)` | signed in | Only for flagged names. Elo and history stay. |
| `my_player()` | signed in | Your own profile plus your private `needs_rename`, and your banner, accent, tagline and `avatar_path`. |
| `update_profile_style(banner, accent, tagline)` | signed in | Your banner preset, accent (0 = rank hue, 1–6) and tagline (≤ 60, blocked wordlist applies). |
| `set_avatar(null)` | signed in | Remove your picture. Pointing at a file isn't allowed anymore: every upload is reviewed (`media_needs_review`). |
| `submit_media(kind, path, mime)` | signed in | `kind` is `avatar` or `banner`. Opens a review for a file you uploaded to `media-pending/<your id>/<kind>-….<ext>` (JPEG, PNG, WebP or GIF). A newer upload of the same kind replaces a pending one. Errors: `media_blocked` (3 rejections in 24h), `rate_limited` (20 an hour). |
| `clear_profile_media(kind)` | signed in | Back to the initial picture or the rank banner. Drops a pending upload of that kind. |
| `media_review_load(id)` / `media_review_finish(id, status, public_path, reason, scores, by)` / `media_reviews_pending(limit)` | server only | Used by the `moderate-media` Edge Function. |
| `has_access()` | signed in | True once you've redeemed an invitation code. Without one, queueing, creating or joining a match and answering raise `no_access`. |
| `next_practice_question(tier)` | signed in | Practice. Tier 1–6 stays there; null = auto (starts at your Elo's tier). Same question until it's answered or skipped. Never the answer. |
| `submit_practice_answer(answer)` | signed in | Marks it and reveals answer + solution. Wrong format doesn't use the question up. |
| `skip_practice_question()` | signed in | Counts as wrong, reveals answer + solution. |
| `practice_stats()` | signed in | Attempted, correct, streak, best streak, per tier, and your saved tier setting. |
| `report_practice_question(question, reason)` | signed in | Only for questions you've attempted in practice. Saved to `reports` with no match. |
| `sprint_pace(preset, against, settings)` | signed in | Your own Sprint pace: correct answers at each second, as an array. Against your best run (`pb`, zetamac only) or last 10 (`avg10`). Null if there's no verified run with those settings. |
| `sprint_stats(preset)` | signed in | Your own Sprint stats, verified runs only: best run (zetamac only), average of the last 10, number of runs, last 50 scores, speed per operation, 5 slowest problems of the last 10 runs. Null preset = all runs. |
| `sprint_start(user, seed, settings, preset, duration_sec)` | server only | Opens a pending Sprint run and expires the player's older pending ones. Returns `{id, started_at}`. Errors: `no_profile`, `rate_limited` (60 starts an hour). |
| `sprint_finish(user, run, status, score, reason, keylog, client_meta, answers)` | server only | Closes the player's pending run as `verified` or `rejected` and saves its answers, all or nothing. Returns `{is_pb}`. Errors: `invalid_status`, `invalid_answers`, `run_not_found`, `run_not_pending`. |
| `get_sprint_runs(cursor)` | signed in | Your own Sprint runs that have ended (verified, rejected, expired), newest first by `ended_at`, 20 per page. The cursor is opaque; null = no more. A bad one raises `invalid_cursor`. |

**Usernames:** 3–20 of a–z A–Z 0–9 _ . -, starting with a letter or digit, never two
symbols in a row. Shown as typed, unique ignoring case. Reserved names and the wordlist
(`wordlists/`, checked after undoing leetspeak) are blocked; brand and staff names (erudent,
admin, mod…) anywhere in a name. A trigger enforces this on every write. Names that broke the
rules when they arrived are flagged in `private.username_flags`, which only the player can see
(via `my_player()`), and can't play until renamed.

**Rules:** questions A/B/C come from one tier below, at, and above the players'
average Elo, worth 1/2/3 points. Ties go to the faster total time on correct answers.
Elo starts at 900, K = 80 for the first 10 matches, then 20. Rank shows after 10 matches.

**Practice:** solo and unrated, never touches Elo. Needs an invitation code and a valid
username, and is off while you're in a live duel. Auto tier: 2 right in a row moves up a tier,
a miss or skip moves down. Questions you've never seen come first, then the ones you practiced
longest ago. Every answer revealed in practice goes into `seen_questions`, so ranked steers
away from it. `practice_state` and `practice_attempts` are unreadable from the browser.

**Sprint:** `sprint_runs` has one row per run, `sprint_answers` one per answered problem. A
signed-in player can read their own runs and the answers in them, never anyone else's; signed
out reads nothing. The owner sees the whole row, including `reject_reason`, `client_meta` and
`keylog`, so don't store anything there they shouldn't see. The browser can't insert, update or
delete, even on its own rows. Only server code writes, with `service_role`, which bypasses row
level security. Deleting a profile deletes its runs; deleting a run deletes its answers.
A run's `status` is `pending`, `verified`, `rejected` or `expired`. `ended_at` is set by whichever
server code moves the run out of `pending`, and is null while it's pending. Each answer can carry
the problem's operation in `op` (`add`, `sub`, `mul` or `div`) and its shown text in `display`;
both can be null.
A run starts with `sprint_start`: a player has one pending run, so older pending ones become
`expired`, and they get 60 starts an hour, whatever became of the runs. It finishes with
`sprint_finish`, once, as `verified` or `rejected`; one bad answer and nothing is saved. `is_pb` is
true when a verified zetamac run scores above 0 and above all the player's earlier verified zetamac
runs. Both trust the `user` they're given, so the server must check who is calling first.

### Sprint function

`functions/sprint` is the Edge Function that starts and submits runs. `handler.ts` holds all the logic
and is tested in `tests/sprint-function.test.ts`; `index.ts` is the thin Deno adapter, the only place
that knows the database calls. Send a `POST` with the player's `Authorization: Bearer <jwt>`. The player
always comes from that token, never from the body.

| Request | Response |
| --- | --- |
| `{action: "start", preset, settings?}` | `{runId, seed, settings, startedAt}` |
| `{action: "submit", runId, keylog: [{t, k}], clientMeta: {tabSwitches, pasteAttempts, userAgent}}` | `{score, status, isPB}`, plus `reason` when rejected |

On start, `preset` is `zetamac`, which always uses the default settings, or `custom`, which needs valid
`settings`. The seed is made on the server. On submit, the server replays the keylog against the stored
seed and settings. The score and answers come from that replay; a score in the body is never read. `t` is
milliseconds since the run started, and so is each saved answer's `t_ms`. `userAgent` is stored up to 512
characters; the replay gets the first 256.

Errors are `{error: code}`:

| Status | Code | When |
| --- | --- | --- |
| 400 | `bad_request` | Not a POST, or a malformed body |
| 400 | `invalid_settings` | Custom settings that aren't allowed |
| 401 | `not_signed_in` | No token, or a bad one |
| 404 | `run_not_found` | No such run, or another player's: they look the same |
| 409 | `run_not_pending` | Already submitted, or expired |
| 413 | `payload_too_large` | Body over 512 KiB |
| 413 | `keylog_too_large` | Over 5000 keys |
| 429 | `rate_limited` | Too many starts |
| 500 | `internal` | Anything else. The cause is never in the response. |

**Time checks:** a run the replay verified is still rejected as `keys_ahead_of_clock` if its last key is
later than the time elapsed on the server, or as `submitted_late` if it arrives more than 30 seconds after
the run's duration. The replay's own rejections come first.

**Before deploying:** `sprint_start` and `sprint_finish` must exist
(`migrations/20261130170000_sprint_start_finish.sql`) and match these calls, made with `service_role`:

- `sprint_start(p_user, p_seed, p_settings, p_preset, p_duration_sec)` returns `{id, started_at}`
- `sprint_finish(p_user, p_run, p_status, p_score, p_reason, p_keylog, p_client_meta, p_answers)` returns `{is_pb}`

### How someone could still cheat

- **Bots:** the client knows the seed, so a bot can work out every answer and fake a human-looking keylog.
- **Key times:** they are reported by the client. The server's elapsed time only bounds them: the last key
  can't be in the future and the run can't arrive too late, but everything in between can be made up.
- **clientMeta:** tab switches, paste attempts and the user agent are all self-reported.
- **Outside help:** a calculator, a second device or another person.
- **Pacing:** staying just above the timing thresholds. Under 10 correct answers, the median pace rule
  doesn't apply at all.
- **Cherry-picking:** abandoning a run that's going badly costs only one of the 60 starts an hour.

## Applying migrations

```bash
npx supabase link --project-ref kkzufqcajtgcyahrniyy
npx supabase db push
```

Or paste the file into Supabase → SQL Editor → Run.

## Tests

`npm test` runs the whole game against an in-memory Postgres (PGlite). No Supabase
account needed. Add a test in `tests/db/` for any rule you change.

## Question pools

Every question is in one pool. **ranked** questions are used by duels and recorded-run
replays, and their answers are only shown after a match. **practice** questions are used
by practice mode, which shows the answer right after each attempt. The two never mix, so
practice can't leak ranked answers. New rows default to ranked. Practice questions live in
the Notion **Practice Bank** (written for practice, or retired from ranked).

## Loading questions

`npm run import-questions` copies every **Approved** question from the Notion Question
Bank into the database and marks it **Live**. Bad answers get marked **Needs fix**.
Add `-- --dry` to preview. Needs the server-only keys in `.env.local` (see `.env.example`).

**Pictures and banners:** nothing a player uploads is public until it's checked. The browser
uploads to the private `media-pending` bucket and calls `submit_media`, then the
`moderate-media` Edge Function sends the image (or up to 16 sampled frames of a GIF) to
OpenAI's free moderation model with a stricter bar than its default, since players are 13+.
Passed: it's copied to the public `avatars` or `banners` bucket and the profile points at it.
Failed: it's deleted. Players can't write to the public buckets. Reviews live in
`private.media_reviews`, which only server code can read; players see their latest state as
`avatar_review` / `banner_review` in `my_player()`.

Secrets for the function (`supabase secrets set NAME=value`):

- `OPENAI_API_KEY`: without it, or when OpenAI is down, uploads wait as `pending` for a person.
- `MEDIA_REVIEW_SECRET` (16+ characters): lets a reviewer work the queue by hand. With the anon
  key as the bearer token, POST to `/functions/v1/moderate-media` with header
  `x-review-secret`: `{"list": true}` returns pending uploads with 10-minute preview links;
  `{"review_id": "…", "decision": "approve" | "reject", "reason": "…"}` decides one.

Deploy with `supabase db push` (the migration), then `supabase functions deploy moderate-media`.
