import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import { DEFAULT_SPRINT_SETTINGS } from "@/lib/sprint";
import { asUser, createDb, makeUser, type Db } from "./harness";

// sprint_start and sprint_finish. PGlite has one connection, so the row locks aren't tested here.

const NOBODY = "00000000-0000-4000-8000-000000000000";
const SETTINGS = JSON.stringify(DEFAULT_SPRINT_SETTINGS);

const START = `select public.sprint_start($1::uuid, $2::text, $3::text::jsonb, $4::text, $5::int) as v`;
const FINISH = `select public.sprint_finish($1::uuid, $2::uuid, $3::text, $4::int, $5::text,
  $6::text::jsonb, $7::text::jsonb, $8::text::jsonb) as v`;

let db: Db;
let me: string;
let users = 0;

const newUser = () => makeUser(db, `racer${users++}`);

beforeAll(async () => {
  db = await createDb();
}, 180_000);

beforeEach(async () => {
  me = await newUser();
}, 180_000);

/** Call as the server does. */
async function asServer<T>(sql: string, params: unknown[]): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.exec(`set local role service_role`);
    return (await tx.query<{ v: T }>(sql, params)).rows[0].v;
  });
}

type StartOpts = { uid?: string; seed?: string | null; settings?: string | null; preset?: string | null; duration?: number };
const start = async (o: StartOpts = {}) =>
  (
    await asServer<{ id: string; started_at: string }>(START, [
      o.uid ?? me,
      o.seed === undefined ? "seed" : o.seed,
      o.settings === undefined ? SETTINGS : o.settings,
      o.preset === undefined ? "zetamac" : o.preset,
      o.duration ?? 120,
    ])
  ).id;

/** `keylog`, `meta` and `answers` are JSON text. */
type FinishOpts = {
  uid?: string;
  status?: string | null;
  score?: number | null;
  reason?: string | null;
  keylog?: string | null;
  meta?: string | null;
  answers?: string | null;
};
const finish = (run: string, o: FinishOpts = {}) =>
  asServer<{ is_pb: boolean }>(FINISH, [
    o.uid ?? me,
    run,
    o.status === undefined ? "verified" : o.status,
    o.score === undefined ? 1 : o.score,
    o.reason ?? null,
    o.keylog === undefined ? "[]" : o.keylog,
    o.meta === undefined ? "{}" : o.meta,
    o.answers === undefined ? "[]" : o.answers,
  ]);

async function play(o: FinishOpts & { preset?: string } = {}) {
  const run = await start({ uid: o.uid, preset: o.preset });
  return (await finish(run, o)).is_pb;
}

type Row = Record<string, unknown>;
const readRun = async (id: string) => (await db.query<Row>(`select * from sprint_runs where id = $1`, [id])).rows[0];
const readAnswers = async (id: string) =>
  (await db.query<Row>(`select * from sprint_answers where run_id = $1 order by problem_index`, [id])).rows;
const readRuns = async (uid: string) =>
  (await db.query<Row>(`select * from sprint_runs where user_id = $1 order by id`, [uid])).rows;

const addRuns = (n: number, minutesAgo: number, status: string) =>
  db.query(
    `insert into sprint_runs (user_id, seed, settings, preset, duration_sec, started_at, status)
     select $1, 'old', '{}'::jsonb, 'custom', 120, now() - make_interval(mins => $3), $4
       from generate_series(1, $2::int)`,
    [me, n, minutesAgo, status],
  );

describe("sprint_start", () => {
  test("expires every pending run of the player, keeping score and submitted_at", async () => {
    await addRuns(3, 5, "pending"); // the table allows several
    await db.query(`update sprint_runs set score = 7, submitted_at = '2026-01-01T00:00:00Z' where user_id = $1`, [me]);
    const other = await start({ uid: await newUser() });
    const run = await start();
    const runs = await readRuns(me);
    expect(runs).toHaveLength(4);
    for (const r of runs.filter((r) => r.id !== run)) {
      expect(r).toMatchObject({ status: "expired", score: 7, submitted_at: new Date("2026-01-01T00:00:00Z") });
      expect(r.ended_at).not.toBeNull();
    }
    expect(await readRun(run)).toMatchObject({ status: "pending", ended_at: null, submitted_at: null, score: 0 });
    expect(await readRun(other)).toMatchObject({ status: "pending", ended_at: null });
  });

  test("leaves finished and already expired runs alone", async () => {
    const expired = await start();
    const verified = await start();
    await finish(verified);
    const rejected = await start();
    await finish(rejected, { status: "rejected", reason: "too_fast" });
    const before = await readRuns(me);
    const run = await start();
    expect((await readRuns(me)).filter((r) => r.id !== run)).toEqual(before);
    expect(before.map((r) => r.id).sort()).toEqual([expired, verified, rejected].sort());
  });

  test("the limit counts every status, and a refused start changes nothing", async () => {
    for (const status of ["pending", "verified", "rejected", "expired"]) await addRuns(15, 59, status);
    await addRuns(5, 61, "verified"); // too old to count
    const before = await readRuns(me);
    await expect(start()).rejects.toThrow(/rate_limited/);
    expect(await readRuns(me)).toEqual(before);
    await start({ uid: await newUser() }); // per player
  });

  test("the 60th start works, the 61st doesn't", async () => {
    await addRuns(59, 10, "expired");
    await start();
    await expect(start()).rejects.toThrow(/rate_limited/);
  });

  test("needs a profile", async () => {
    await expect(start({ uid: NOBODY })).rejects.toThrow(/no_profile/);
    await expect(asServer(START, [null, "seed", SETTINGS, "zetamac", 120])).rejects.toThrow(/no_profile/);
  });

  test("a bad argument rolls back the expiry too", async () => {
    await start();
    const before = await readRuns(me);
    const bad: StartOpts[] = [
      { preset: "other" },
      { preset: null },
      { seed: null },
      { settings: null },
      { duration: 29 },
      { duration: 601 },
    ];
    for (const o of bad) {
      await expect(start(o), JSON.stringify(o)).rejects.toThrow(/violates/);
      expect(await readRuns(me)).toEqual(before);
    }
  });
});

describe("sprint_finish", () => {
  test("only verified and rejected are valid statuses", async () => {
    const run = await start();
    for (const status of [null, "", "pending", "expired", "Verified"]) {
      await expect(finish(run, { status }), String(status)).rejects.toThrow(/invalid_status/);
    }
    expect(await readRun(run)).toMatchObject({ status: "pending", ended_at: null });
  });

  test("answers must be an array", async () => {
    const run = await start();
    for (const answers of [`{}`, `"[]"`, `7`, `true`]) {
      await expect(finish(run, { answers }), answers).rejects.toThrow(/invalid_answers/);
    }
    expect(await readRun(run)).toMatchObject({ status: "pending", ended_at: null });
  });

  test("null keylog, client_meta and answers become empty", async () => {
    for (const empty of [null, "null"]) {
      const run = await start();
      await finish(run, { keylog: empty, meta: empty, answers: empty });
      expect(await readRun(run)).toMatchObject({ status: "verified", keylog: [], client_meta: {} });
      expect(await readAnswers(run)).toEqual([]);
    }
  });

  test("optional answer fields can be left out", async () => {
    const run = await start();
    await finish(run, { answers: `[{"problem_index": 0, "correct": false, "t_ms": 0}]` });
    expect(await readAnswers(run)).toEqual([
      { run_id: run, problem_index: 0, typed_value: null, correct: false, t_ms: 0, op: null, display: null },
    ]);
  });

  test("only a rejected run keeps its reason", async () => {
    const ok = await start();
    await finish(ok, { reason: "ignored" });
    expect(await readRun(ok)).toMatchObject({ status: "verified", reject_reason: null });
    const bad = await start();
    await finish(bad, { status: "rejected", reason: "too_fast", score: 5 });
    const row = await readRun(bad);
    expect(row).toMatchObject({ status: "rejected", reject_reason: "too_fast", score: 5 });
    expect(row.submitted_at).not.toBeNull();
    expect(row.ended_at).toEqual(row.submitted_at);
  });

  test("a missing run, another player's run and a missing profile look the same", async () => {
    const run = await start();
    const before = await readRun(run);
    await expect(finish(NOBODY)).rejects.toThrow(/run_not_found/);
    await expect(finish(run, { uid: await newUser() })).rejects.toThrow(/run_not_found/);
    await expect(finish(run, { uid: NOBODY })).rejects.toThrow(/run_not_found/);
    expect(await readRun(run)).toEqual(before);
  });

  test("a finished or expired run can't be finished again", async () => {
    const expired = await start();
    const verified = await start();
    await finish(verified, { score: 3, answers: `[{"problem_index": 0, "correct": true, "t_ms": 5}]` });
    const rejected = await start();
    await finish(rejected, { status: "rejected", reason: "too_fast" });
    const before = await readRuns(me);
    const again = { score: 99, answers: `[{"problem_index": 1, "correct": true, "t_ms": 5}]` };
    for (const run of [expired, verified, rejected]) {
      await expect(finish(run, again)).rejects.toThrow(/run_not_pending/);
    }
    expect(await readRuns(me)).toEqual(before);
    expect(await readAnswers(verified)).toHaveLength(1);
  });

  test("one bad answer saves nothing", async () => {
    const run = await start();
    const before = await readRun(run);
    const good = { problem_index: 0, typed_value: "4", correct: true, t_ms: 10, op: "add", display: "2 + 2" };
    const bad: unknown[] = [
      good, // a duplicate problem_index
      { ...good, problem_index: -1 },
      { ...good, problem_index: null },
      { ...good, problem_index: 1, t_ms: -1 },
      { ...good, problem_index: 1, t_ms: "soon" },
      { ...good, problem_index: 1, correct: null },
      { ...good, problem_index: 1, op: "pow" },
      {},
      7,
    ];
    for (const b of bad) {
      await expect(finish(run, { answers: JSON.stringify([good, b]) }), JSON.stringify(b)).rejects.toThrow();
      expect(await readRun(run)).toEqual(before);
      expect(await readAnswers(run)).toEqual([]);
    }
    expect(await finish(run, { answers: JSON.stringify([good]) })).toEqual({ is_pb: true });
  });

  test("a bad score saves nothing", async () => {
    const run = await start();
    const before = await readRun(run);
    for (const score of [-1, null]) await expect(finish(run, { score })).rejects.toThrow(/violates/);
    expect(await readRun(run)).toEqual(before);
  });

  test("is_pb: a verified zetamac score above 0 and above the previous best", async () => {
    expect(await play({ uid: await newUser(), score: 90 })).toBe(true); // someone else's best doesn't count
    expect(await play({ score: 0 })).toBe(false);
    expect(await play({ score: 80, preset: "custom" })).toBe(false);
    expect(await play({ score: 70, status: "rejected", reason: "too_fast" })).toBe(false);
    expect(await play({ score: 10 })).toBe(true); // none of the above set a best
    expect(await play({ score: 10 })).toBe(false); // a tie
    expect(await play({ score: 9 })).toBe(false);
    expect(await play({ score: 10 })).toBe(false); // the best, not the latest
    expect(await play({ score: 12, status: "rejected" })).toBe(false);
    expect(await play({ score: 12, preset: "custom" })).toBe(false);
    expect(await play({ score: 11 })).toBe(true);
  });
});

test("only the server can run them", async () => {
  const run = await start();
  const denied = /permission denied/;
  for (const uid of [me, null]) {
    await expect(asUser(db, uid, START, [me, "seed", SETTINGS, "zetamac", 120])).rejects.toThrow(denied);
    await expect(asUser(db, uid, FINISH, [me, run, "verified", 99, null, "[]", "{}", "[]"])).rejects.toThrow(denied);
  }
  expect(await readRun(run)).toMatchObject({ status: "pending", score: 0 });
});
