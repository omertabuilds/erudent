import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import type { SprintStatsResult } from "@/lib/erudent";
import { DEFAULT_SPRINT_SETTINGS } from "@/lib/sprint";
import { createDb, makeUser, rpc, type Db } from "./harness";

// sprint_stats edge cases: missing values, rounding, ties, bad arguments.

let db: Db;
let me: string;
let users = 0;
let runs = 0;

beforeAll(async () => {
  db = await createDb();
}, 180_000);

beforeEach(async () => {
  me = await makeUser(db, `stats${users++}`);
}, 180_000);

type Answer = { t: number; op?: string | null; display?: string | null };
type RunOpts = { id?: string; score?: number; ended?: string | null; answers?: Answer[] };

/** Ids that sort in the order of `n`, unique across tests. */
const runId = (n: number) => `${String(users).padStart(8, "0")}-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** A verified zetamac run with every answer correct. `t` is an answer's t_ms. */
async function addRun(o: RunOpts = {}) {
  const id = o.id ?? runId(1_000_000 + runs++);
  await db.query(
    `insert into sprint_runs (id, user_id, seed, settings, preset, score, duration_sec, ended_at, status)
     values ($1, $2, 'seed', $3::text::jsonb, 'zetamac', $4, 120, $5::text::timestamptz, 'verified')`,
    [id, me, JSON.stringify(DEFAULT_SPRINT_SETTINGS), o.score ?? 0, o.ended === undefined ? "2026-01-01T00:02:00Z" : o.ended],
  );
  for (const [i, a] of (o.answers ?? []).entries()) {
    await db.query(
      `insert into sprint_answers (run_id, problem_index, typed_value, correct, t_ms, op, display)
       values ($1, $2, '1', true, $3, $4, $5)`,
      [id, i, a.t, a.op === undefined ? "add" : a.op, a.display === undefined ? "1 + 1" : a.display],
    );
  }
  return id;
}

const stats = (preset: string | null = "zetamac") => rpc<SprintStatsResult>(db, me, "sprint_stats", [preset]);

describe("sprint_stats", () => {
  test("answers with no op or no display are left out, but their time isn't added to the next one", async () => {
    await addRun({
      answers: [
        { t: 1000, op: null, display: "no op" },
        { t: 3000, display: null },
        { t: 6000, display: "both" },
        { t: 10_000, op: null, display: null },
        { t: 10_500, op: "div", display: "last" },
      ],
    });
    const s = await stats();
    expect(s.perOp).toEqual({
      add: { count: 2, avgMs: 2500 },
      sub: { count: 0, avgMs: null },
      mul: { count: 0, avgMs: null },
      div: { count: 1, avgMs: 500 },
    });
    expect(s.slowest).toEqual([
      { display: "both", ms: 3000 },
      { display: "no op", ms: 1000 },
      { display: "last", ms: 500 },
    ]);
  });

  test("a run with no ended_at is the oldest", async () => {
    // Highest id, so id alone would make it the newest.
    await addRun({ id: runId(99), score: 50, ended: null, answers: [{ t: 90_000, display: "old" }] });
    for (let i = 1; i <= 10; i++) await addRun({ id: runId(i), score: 10, ended: `2026-01-01T00:${10 + i}:00Z` });
    const s = await stats();
    expect(s.totalRuns).toBe(11);
    expect(s.last10Avg).toBe(10);
    expect(s.slowest).toEqual([]);
    expect(s.trend).toHaveLength(11);
    expect(s.trend[0]).toEqual({ date: null, score: 50 });
    expect(s.pb).toEqual({ score: 50, runId: runId(99), date: null });
    expect(s.perOp.add).toEqual({ count: 1, avgMs: 90_000 }); // all runs, not only the last 10
  });

  test("pb: a tie goes to the run that ended first, no ended_at last, then the lowest id", async () => {
    await addRun({ id: runId(1), score: 7, ended: null });
    await addRun({ id: runId(5), score: 7, ended: "2026-01-02T00:00:00Z" });
    await addRun({ id: runId(4), score: 7, ended: "2026-01-02T00:00:00Z" });
    await addRun({ id: runId(2), score: 7, ended: "2026-01-03T00:00:00Z" });
    expect((await stats()).pb?.runId).toBe(runId(4));
  });

  test("last10Avg has 2 decimals, avgMs has none", async () => {
    await addRun({ score: 1, answers: [{ t: 1000 }, { t: 2000 }, { t: 3001 }] }); // 1000.33
    await addRun({
      score: 2,
      answers: [
        { t: 1000, op: "mul" },
        { t: 2001, op: "mul" }, // 1000.5
      ],
    });
    await addRun({ score: 2 });
    const s = await stats();
    expect(s.last10Avg).toBe(1.67);
    expect(s.perOp.add.avgMs).toBe(1000);
    expect(s.perOp.mul.avgMs).toBe(1001);
  });

  test("slowest: ties go to the newer run, then the earlier problem, also at the cut", async () => {
    const answers = (name: string) => [1, 2, 3].map((i) => ({ t: i * 1000, display: `${name} ${i}` }));
    await addRun({ id: runId(9), ended: "2026-01-01T00:00:00Z", answers: answers("old") });
    await addRun({ id: runId(1), ended: "2026-01-02T00:00:00Z", answers: answers("new") });
    expect((await stats()).slowest.map((p) => p.display)).toEqual(["new 1", "new 2", "new 3", "old 1", "old 2"]);
  });

  test("a run with no answers still counts", async () => {
    const id = await addRun();
    const s = await stats();
    expect(s.pb).toMatchObject({ score: 0, runId: id });
    expect(s.last10Avg).toBe(0);
    expect(s.totalRuns).toBe(1);
    expect(s.trend.map((p) => p.score)).toEqual([0]);
    for (const op of ["add", "sub", "mul", "div"] as const) expect(s.perOp[op]).toEqual({ count: 0, avgMs: null });
    expect(s.slowest).toEqual([]);
  });

  test("an empty preset is refused", async () => {
    await expect(stats("")).rejects.toThrow(/invalid_preset/);
  });
});
