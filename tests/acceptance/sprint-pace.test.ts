import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import * as erudent from "@/lib/erudent";
import { DEFAULT_SPRINT_SETTINGS, type SprintSettings } from "@/lib/sprint";
import { asUser, createDb, makeUser, type Db } from "../db/harness";

// Sprint pace curve: correct answers so far at each second, for the best run or the last 10.

let db: Db;
let me: string;
let users = 0;

beforeAll(async () => {
  db = await createDb();
}, 180_000);

beforeEach(async () => {
  me = await makeUser(db, `pacer${users++}`);
}, 180_000);

/** Fails as an assertion (not a SQL error) while the function doesn't exist. */
async function requireFn() {
  const r = await db.query(
    `select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'sprint_pace'`,
  );
  expect(r.rows.length, "public.sprint_pace exists").toBe(1);
}

const CUSTOM: SprintSettings = { durationSec: 30, ops: { add: { aMin: 2, aMax: 9, bMin: 2, bMax: 9 } } };

type RunOpts = {
  uid?: string;
  preset?: "zetamac" | "custom";
  settings?: SprintSettings;
  status?: "pending" | "verified" | "rejected";
  score?: number;
  minute?: number; // order of the runs in time
  right?: number[]; // t_ms of correct answers
  wrong?: number[]; // t_ms of wrong answers
};

async function addRun(o: RunOpts = {}) {
  const settings = o.settings ?? DEFAULT_SPRINT_SETTINGS;
  const right = o.right ?? [];
  const at = Date.UTC(2026, 0, 1, 0, 5 * (o.minute ?? 0));
  const r = await db.query<{ id: string }>(
    `insert into sprint_runs (user_id, seed, settings, preset, score, duration_sec, started_at, submitted_at, status)
     values ($1, 'seed', $2::text::jsonb, $3, $4, $5, $6::text::timestamptz, $7::text::timestamptz, $8) returning id`,
    [
      o.uid ?? me,
      JSON.stringify(settings),
      o.preset ?? "zetamac",
      o.score ?? right.length,
      settings.durationSec,
      new Date(at).toISOString(),
      new Date(at + settings.durationSec * 1000).toISOString(),
      o.status ?? "verified",
    ],
  );
  const answers = [
    ...right.map((t) => ({ t, ok: true })),
    ...(o.wrong ?? []).map((t) => ({ t, ok: false })),
  ].sort((x, y) => x.t - y.t);
  for (const [i, x] of answers.entries()) {
    await db.query(
      `insert into sprint_answers (run_id, problem_index, typed_value, correct, t_ms) values ($1, $2, '1', $3, $4)`,
      [r.rows[0].id, i, x.ok, x.t],
    );
  }
}

async function pace(preset: string, against: string, settings: unknown = null, uid: string | null = me) {
  const rows = await asUser<{ v: number[] | null }>(
    db,
    uid,
    `select public.sprint_pace($1, $2, $3::text::jsonb) as v`,
    [preset, against, settings === null ? null : JSON.stringify(settings)],
  );
  return rows[0].v;
}

function expectMonotonic(curve: number[] | null) {
  expect(Array.isArray(curve)).toBe(true);
  const c = curve as number[];
  expect(c[0]).toBe(0);
  for (let s = 1; s < c.length; s++) expect(c[s], `second ${s}`).toBeGreaterThanOrEqual(c[s - 1]);
}

describe("sprint_pace", () => {
  test("pb: counts correct answers up to each second of the run", async () => {
    await requireFn();
    await addRun({ right: [1000, 1001, 2500, 120_000], wrong: [500, 3000] });
    const c = await pace("zetamac", "pb");
    expectMonotonic(c);
    expect(c).toHaveLength(121);
    expect(c?.slice(0, 6)).toEqual([0, 1, 2, 3, 3, 3]);
    expect(c?.[119]).toBe(3);
    expect(c?.[120]).toBe(4);
    // settings may be left out
    const rows = await asUser<{ v: number[] }>(db, me, `select public.sprint_pace('zetamac', 'pb') as v`);
    expect(rows[0].v).toEqual(c);
  });

  test("pb: the best verified zetamac run of the caller, whatever else exists", async () => {
    await requireFn();
    const other = await makeUser(db, `other${users++}`);
    await addRun({ minute: 1, score: 5, right: [1000, 2000, 3000, 4000, 5000] });
    await addRun({ minute: 2, score: 3, right: [100, 200, 300] });
    const decoy = { right: [10, 20, 30, 40, 50, 60, 70], score: 99, minute: 3 };
    await addRun({ ...decoy, status: "pending" });
    await addRun({ ...decoy, status: "rejected" });
    await addRun({ ...decoy, uid: other });
    await addRun({ ...decoy, preset: "custom", settings: CUSTOM });
    await addRun({ ...decoy, settings: { ...DEFAULT_SPRINT_SETTINGS, durationSec: 60 } });
    const c = await pace("zetamac", "pb");
    expect(c).toHaveLength(121);
    expect(c?.slice(0, 7)).toEqual([0, 1, 2, 3, 4, 5, 5]);
    expect(c?.[120]).toBe(5);
  });

  test("null when there is nothing to pace against", async () => {
    await requireFn();
    expect(await pace("zetamac", "pb")).toBeNull();
    expect(await pace("zetamac", "avg10")).toBeNull();
    expect(await pace("custom", "avg10", CUSTOM)).toBeNull();
    await addRun({ status: "pending", right: [1000] });
    await addRun({ status: "rejected", right: [1000] });
    expect(await pace("zetamac", "pb")).toBeNull();
    expect(await pace("zetamac", "avg10")).toBeNull();
  });

  test("pb is null for custom settings, even with matching runs", async () => {
    await requireFn();
    await addRun({ preset: "custom", settings: CUSTOM, right: [1000] });
    expect(await pace("custom", "pb", CUSTOM)).toBeNull();
  });

  test("avg10: averages the runs that exist, to 2 decimals", async () => {
    await requireFn();
    await addRun({ minute: 1, right: [1000, 2000] });
    await addRun({ minute: 2, right: [2000] });
    await addRun({ minute: 3 }); // no answers: counts as 0
    await addRun({ minute: 4, status: "pending", right: [10, 20, 30] });
    const c = await pace("zetamac", "avg10");
    expectMonotonic(c);
    expect(c).toHaveLength(121);
    expect(c?.slice(0, 4)).toEqual([0, 0.33, 1, 1]);
    await addRun({ minute: 5, right: [500, 600] });
    await addRun({ minute: 6, right: [500] });
    await addRun({ minute: 7, right: [900] });
    // second 1: (1 + 0 + 0 + 2 + 1 + 1) / 6, second 2: (2 + 1 + 0 + 2 + 1 + 1) / 6
    expect((await pace("zetamac", "avg10"))?.slice(0, 3)).toEqual([0, 0.83, 1.17]);
  });

  test("avg10: only the last 10 runs count", async () => {
    await requireFn();
    // The newest run is inserted first, so insertion order can't stand in for time.
    await addRun({ minute: 50, right: [1000, 1000, 1000] });
    for (let i = 1; i <= 9; i++) await addRun({ minute: 10 + i, right: [1000] });
    await addRun({ minute: 1, right: [10, 20, 30, 40, 50, 60, 70, 80, 90, 100] }); // 11th newest
    const c = await pace("zetamac", "avg10");
    expect(c?.slice(0, 3)).toEqual([0, 1.2, 1.2]);
  });

  test("avg10 custom: matches stored settings regardless of key order", async () => {
    await requireFn();
    await addRun({ minute: 1, preset: "custom", settings: CUSTOM, right: [1000, 30_000] });
    await addRun({
      minute: 2,
      preset: "custom",
      settings: { durationSec: 30, ops: { add: { aMin: 2, aMax: 10, bMin: 2, bMax: 9 } } },
      right: [10, 20, 30],
    });
    await addRun({ minute: 3, right: [10, 20, 30] });
    const c = await pace("custom", "avg10", { ops: { add: { bMax: 9, bMin: 2, aMax: 9, aMin: 2 } }, durationSec: 30 });
    expectMonotonic(c);
    expect(c).toHaveLength(31);
    expect(c?.slice(0, 3)).toEqual([0, 1, 1]);
    expect(c?.[29]).toBe(1);
    expect(c?.[30]).toBe(2);
  });

  test("refuses bad arguments and signed-out callers", async () => {
    await requireFn();
    await expect(pace("custom", "avg10")).rejects.toThrow(/invalid_settings/);
    await expect(pace("other", "pb")).rejects.toThrow(/invalid_preset/);
    await expect(pace("zetamac", "avg5")).rejects.toThrow(/invalid_against/);
    await expect(pace("zetamac", "pb", null, null)).rejects.toThrow(/permission denied|not_signed_in/);
  });

  test("api.sprintPace calls the function", async () => {
    const fn = (erudent.api as unknown as Record<string, unknown>).sprintPace;
    expect(typeof fn).toBe("function");
    const calls: unknown[][] = [];
    const sb = {
      rpc: async (...args: unknown[]) => {
        calls.push(args);
        return { data: [0, 1], error: null };
      },
    };
    const sprintPace = fn as (...args: unknown[]) => Promise<unknown>;
    expect(await sprintPace(sb, "zetamac", "pb")).toEqual([0, 1]);
    await sprintPace(sb, "custom", "avg10", CUSTOM);
    expect(calls).toEqual([
      ["sprint_pace", { p_preset: "zetamac", p_against: "pb", p_settings: null }],
      ["sprint_pace", { p_preset: "custom", p_against: "avg10", p_settings: CUSTOM }],
    ]);
  });
});
