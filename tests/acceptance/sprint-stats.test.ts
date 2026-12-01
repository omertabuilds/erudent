import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import * as erudent from "@/lib/erudent";
import { DEFAULT_SPRINT_SETTINGS } from "@/lib/sprint";
import { asUser, createDb, makeUser, type Db } from "../db/harness";

// Sprint stats: personal best, averages, trend, per-operation speed and slowest problems.

let db: Db;
let me: string;
let users = 0;

beforeAll(async () => {
  db = await createDb();
}, 180_000);

beforeEach(async () => {
  me = await makeUser(db, `stats${users++}`);
}, 180_000);

/** Fails as an assertion (not a SQL error) while the function doesn't exist. */
async function requireFn() {
  const r = await db.query(
    `select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'sprint_stats'`,
  );
  expect(r.rows.length, "public.sprint_stats exists").toBe(1);
}

type Op = "add" | "sub" | "mul" | "div";
/** [op, display, time spent on this problem, correct] */
type Answer = [Op, string, number, boolean];
type RunOpts = {
  uid?: string;
  id?: string;
  preset?: "zetamac" | "custom";
  status?: "pending" | "verified" | "rejected" | "expired";
  score?: number;
  minute?: number; // order of the runs in time
  answers?: Answer[];
};

const endedAt = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();

async function addRun(o: RunOpts = {}): Promise<string> {
  const status = o.status ?? "verified";
  const r = await db.query<{ id: string }>(
    `insert into sprint_runs (id, user_id, seed, settings, preset, score, duration_sec, started_at, submitted_at, ended_at, status)
     values (coalesce($1::text::uuid, gen_random_uuid()), $2, 'seed', $3::text::jsonb, $4, $5, 120, '2025-01-01T00:00:00Z',
             '2025-01-01T00:02:00Z', $6::text::timestamptz, $7) returning id`,
    [
      o.id ?? null,
      o.uid ?? me,
      JSON.stringify(DEFAULT_SPRINT_SETTINGS),
      o.preset ?? "zetamac",
      o.score ?? 0,
      status === "pending" ? null : endedAt(o.minute ?? 0),
      status,
    ],
  );
  const id = r.rows[0].id;
  let t = 0;
  for (const [i, [op, display, ms, correct]] of (o.answers ?? []).entries()) {
    t += ms;
    await db.query(
      `insert into sprint_answers (run_id, problem_index, typed_value, correct, t_ms, op, display)
       values ($1, $2, '1', $3, $4, $5, $6)`,
      [id, i, correct, t, op, display],
    );
  }
  return id;
}

type Stats = {
  pb: { score: number; runId: string; date: string } | null;
  last10Avg: number | null;
  totalRuns: number;
  trend: { date: string; score: number }[];
  perOp: Record<Op, { count: number; avgMs: number | null }>;
  slowest: { display: string; ms: number }[];
};

const iso = (d: string) => new Date(d).toISOString();

async function stats(preset: string | null = null, uid: string | null = me): Promise<Stats> {
  const rows = await asUser<{ v: Stats }>(db, uid, `select public.sprint_stats($1) as v`, [preset]);
  const v = rows[0].v;
  // Dates come back in the session's time zone format; compare instants.
  return {
    ...v,
    pb: v.pb && { ...v.pb, date: iso(v.pb.date) },
    trend: v.trend.map((p) => ({ ...p, date: iso(p.date) })),
  };
}

const NONE = { count: 0, avgMs: null };
const EMPTY: Stats = {
  pb: null,
  last10Avg: null,
  totalRuns: 0,
  trend: [],
  perOp: { add: NONE, sub: NONE, mul: NONE, div: NONE },
  slowest: [],
};

describe("sprint_stats", () => {
  test("no runs: zeros, nulls and empty arrays", async () => {
    await requireFn();
    for (const preset of [null, "zetamac", "custom"]) expect(await stats(preset), String(preset)).toEqual(EMPTY);
    const rows = await asUser<{ v: Stats }>(db, me, `select public.sprint_stats() as v`);
    expect(rows[0].v).toEqual(EMPTY);
  });

  test("every field, for each preset filter", async () => {
    await requireFn();
    // The later of the two tied runs is inserted first.
    await addRun({ minute: 2, score: 3, answers: [["add", "1 + 1", 5000, true]] });
    const first = await addRun({
      minute: 1,
      score: 3,
      answers: [
        ["add", "2 + 2", 1000, true],
        ["sub", "9 - 1", 20_000, false],
        ["mul", "3 x 3", 3000, true],
      ],
    });
    await addRun({ minute: 3, preset: "custom", score: 9, answers: [["div", "8 / 2", 4000, true]] });

    const zetamac: Stats = {
      pb: { score: 3, runId: first, date: endedAt(1) },
      last10Avg: 3,
      totalRuns: 2,
      trend: [
        { date: endedAt(1), score: 3 },
        { date: endedAt(2), score: 3 },
      ],
      perOp: { add: { count: 2, avgMs: 3000 }, sub: NONE, mul: { count: 1, avgMs: 3000 }, div: NONE },
      slowest: [
        { display: "1 + 1", ms: 5000 },
        { display: "3 x 3", ms: 3000 },
        { display: "2 + 2", ms: 1000 },
      ],
    };
    expect(await stats("zetamac")).toEqual(zetamac);
    expect(await stats("custom")).toEqual({
      pb: null,
      last10Avg: 9,
      totalRuns: 1,
      trend: [{ date: endedAt(3), score: 9 }],
      perOp: { add: NONE, sub: NONE, mul: NONE, div: { count: 1, avgMs: 4000 } },
      slowest: [{ display: "8 / 2", ms: 4000 }],
    });
    expect(await stats()).toEqual({
      pb: null,
      last10Avg: 5,
      totalRuns: 3,
      trend: [...zetamac.trend, { date: endedAt(3), score: 9 }],
      perOp: { ...zetamac.perOp, div: { count: 1, avgMs: 4000 } },
      slowest: [
        { display: "1 + 1", ms: 5000 },
        { display: "8 / 2", ms: 4000 },
        { display: "3 x 3", ms: 3000 },
        { display: "2 + 2", ms: 1000 },
      ],
    });
  });

  test("only the caller's verified runs count", async () => {
    await requireFn();
    const other = await makeUser(db, `other${users++}`);
    const decoy: RunOpts = { minute: 9, score: 99, answers: [["add", "50 + 50", 9000, true]] };
    for (const status of ["pending", "rejected", "expired"] as const) await addRun({ ...decoy, status });
    await addRun({ ...decoy, uid: other });
    expect(await stats()).toEqual(EMPTY);
    expect(await stats("zetamac")).toEqual(EMPTY);
    const mine = await addRun({ minute: 1, score: 2 });
    const s = await stats("zetamac");
    expect(s.pb).toEqual({ score: 2, runId: mine, date: endedAt(1) });
    expect(s.totalRuns).toBe(1);
    expect(s.perOp).toEqual(EMPTY.perOp);
    expect(s.slowest).toEqual([]);
  });

  test("last 10, last 50 and all runs", async () => {
    await requireFn();
    const answers: Record<number, Answer[]> = {
      1: [["sub", "oldest", 60_000, true]],
      42: [["mul", "11th newest", 50_000, true]],
      43: [["mul", "10th newest", 7000, true]],
      51: [
        ["add", "a", 4000, true],
        ["add", "wrong", 30_000, false],
        ["add", "b", 1000, true],
        ["add", "a", 4100, true],
        ["add", "c", 3000, true],
        ["add", "d", 2000, true],
      ],
    };
    // Newest first, so insertion order can't stand in for time. Scores are 1 to 52.
    for (let i = 52; i >= 1; i--) await addRun({ minute: i, score: i, answers: answers[i] });
    const s = await stats("zetamac");
    expect(s.pb?.score).toBe(52);
    expect(s.totalRuns).toBe(52);
    expect(s.last10Avg).toBe(47.5);
    expect(s.trend).toEqual(Array.from({ length: 50 }, (_, i) => ({ date: endedAt(i + 3), score: i + 3 })));
    expect(s.slowest).toEqual([
      { display: "10th newest", ms: 7000 },
      { display: "a", ms: 4100 },
      { display: "a", ms: 4000 },
      { display: "c", ms: 3000 },
      { display: "d", ms: 2000 },
    ]);
    expect(s.perOp).toEqual({
      add: { count: 5, avgMs: 2820 },
      sub: { count: 1, avgMs: 60_000 },
      mul: { count: 2, avgMs: 28_500 },
      div: NONE,
    });
  });

  test("runs that ended together are ordered by id", async () => {
    await requireFn();
    const prefix = `${String(users).padStart(8, "0")}-0000-4000-8000-0000000000`;
    for (let i = 11; i >= 1; i--) {
      await addRun({ id: `${prefix}${String(i).padStart(2, "0")}`, minute: 5, score: i === 1 ? 100 : i });
    }
    const s = await stats("zetamac");
    expect(s.last10Avg).toBe(6.5); // 2 to 11: the lowest id is the oldest
    expect(s.trend.map((p) => p.score)).toEqual([100, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  });

  test("refuses bad presets and signed-out callers", async () => {
    await requireFn();
    await expect(stats("other")).rejects.toThrow(/invalid_preset/);
    await expect(stats(null, null)).rejects.toThrow(/permission denied|not_signed_in/);
    await expect(
      db.transaction(async (tx) => {
        await tx.query(`select set_config('request.jwt.claim.sub', '', true)`);
        await tx.exec(`set local role authenticated`);
        await tx.query(`select public.sprint_stats(null)`);
      }),
    ).rejects.toThrow(/not_signed_in/);
    const r = await db.query(
      `select role, has_function_privilege(role, 'public.sprint_stats(text)', 'execute') as ok
         from unnest(array['anon', 'authenticated']) as role`,
    );
    expect(r.rows).toEqual([
      { role: "anon", ok: false },
      { role: "authenticated", ok: true },
    ]);
  });
});

describe("app code and docs", () => {
  test("api.sprintStats calls the function", async () => {
    const fn = (erudent.api as unknown as Record<string, unknown>).sprintStats;
    expect(typeof fn).toBe("function");
    const calls: unknown[][] = [];
    const sb = {
      rpc: async (...args: unknown[]) => {
        calls.push(args);
        return { data: EMPTY, error: null };
      },
    };
    const sprintStats = fn as (...args: unknown[]) => Promise<unknown>;
    expect(await sprintStats(sb)).toEqual(EMPTY);
    await sprintStats(sb, "zetamac");
    expect(calls).toEqual([
      ["sprint_stats", { p_preset: null }],
      ["sprint_stats", { p_preset: "zetamac" }],
    ]);
  });

  test("invalid_preset has its own message", () => {
    const text = erudent.friendlyError(new Error("invalid_preset"));
    expect(text).not.toBe(erudent.friendlyError(new Error("some unknown code")));
    expect(text).not.toContain("_");
  });

  test("the README documents it", () => {
    expect(readFileSync(join(__dirname, "../../supabase/README.md"), "utf8")).toContain("sprint_stats(");
  });
});
