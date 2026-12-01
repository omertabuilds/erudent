import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import { DEFAULT_SPRINT_SETTINGS } from "@/lib/sprint";
import { createDb, makeUser, rpc, type Db } from "./harness";

// sprint_pace edge cases: ties, answers at the very start and past the end, bad arguments.

let db: Db;
let me: string;
let users = 0;

beforeAll(async () => {
  db = await createDb();
}, 180_000);

beforeEach(async () => {
  me = await makeUser(db, `racer${users++}`);
}, 180_000);

type RunOpts = { score?: number; started?: string; submitted?: string | null; preset?: string; settings?: object };

/** A verified run whose correct answers came at `right` (t_ms). */
async function addRun(right: number[], o: RunOpts = {}) {
  const r = await db.query<{ id: string }>(
    `insert into sprint_runs (user_id, seed, settings, preset, score, duration_sec, started_at, submitted_at, status)
     values ($1, 'seed', $2::text::jsonb, $3, $4, 120, $5::text::timestamptz, $6::text::timestamptz, 'verified')
     returning id`,
    [
      me,
      JSON.stringify(o.settings ?? DEFAULT_SPRINT_SETTINGS),
      o.preset ?? "zetamac",
      o.score ?? right.length,
      o.started ?? "2026-01-01T00:00:00Z",
      o.submitted === undefined ? "2026-01-01T00:02:00Z" : o.submitted,
    ],
  );
  for (const [i, t] of right.entries()) {
    await db.query(
      `insert into sprint_answers (run_id, problem_index, typed_value, correct, t_ms) values ($1, $2, '1', true, $3)`,
      [r.rows[0].id, i, t],
    );
  }
}

/** `settings` is JSON text. */
const pace = (preset: string | null, against: string | null, settings: string | null = null) =>
  rpc<number[] | null>(db, me, "sprint_pace", [preset, against, settings]);

describe("sprint_pace", () => {
  test("pb: a tie goes to the earliest submitted run, unsubmitted ones last", async () => {
    // Started first but submitted later, so started_at alone would pick the wrong run.
    await addRun([5000], { score: 7, started: "2026-01-01T00:00:00Z", submitted: "2026-01-03T00:00:00Z" });
    await addRun([1000], { score: 7, started: "2026-01-02T00:00:00Z", submitted: "2026-01-02T00:02:00Z" });
    await addRun([9000], { score: 7, started: "2025-12-01T00:00:00Z", submitted: null });
    expect((await pace("zetamac", "pb"))?.slice(0, 7)).toEqual([0, 1, 1, 1, 1, 1, 1]);
  });

  test("pb: a tie on submitted_at goes to the earliest started run", async () => {
    await addRun([5000], { score: 7, started: "2026-01-01T00:00:30Z" });
    await addRun([1000], { score: 7, started: "2026-01-01T00:00:00Z" });
    expect((await pace("zetamac", "pb"))?.slice(0, 3)).toEqual([0, 1, 1]);
  });

  test("avg10: unsubmitted runs are the oldest", async () => {
    await addRun([100, 200, 300], { started: "2026-06-01T00:00:00Z", submitted: null });
    for (let i = 0; i < 10; i++) await addRun([1000]);
    expect((await pace("zetamac", "avg10"))?.slice(0, 3)).toEqual([0, 1, 1]);
  });

  test("an answer at 0 ms counts from second 1, one past the end never counts", async () => {
    await addRun([0, 119_001, 120_001, 2_147_483_647]);
    for (const against of ["pb", "avg10"]) {
      const c = await pace("zetamac", against);
      expect(c).toHaveLength(121);
      expect(c?.slice(0, 2)).toEqual([0, 1]);
      expect(c?.slice(119)).toEqual([1, 2]);
    }
  });

  test("a run with no answers is a flat line, not null", async () => {
    await addRun([]);
    const flat = Array(121).fill(0);
    expect(await pace("zetamac", "pb")).toEqual(flat);
    expect(await pace("zetamac", "avg10")).toEqual(flat);
  });

  test("zetamac ignores the settings argument", async () => {
    await addRun([1000]);
    expect(await pace("zetamac", "pb", `{"durationSec": 5}`)).toHaveLength(121);
  });

  test("junk custom settings give null", async () => {
    await addRun([1000], { preset: "custom" });
    const junk = [`{}`, `[]`, `7`, `{"durationSec": "soon"}`, `{"durationSec": 1e12}`, `{"durationSec": -1, "ops": {}}`];
    for (const settings of junk) {
      expect(await pace("custom", "avg10", settings), settings).toBeNull();
      expect(await pace("custom", "pb", settings), settings).toBeNull();
    }
  });

  test("bad arguments", async () => {
    await expect(pace(null, "pb")).rejects.toThrow(/invalid_preset/);
    await expect(pace("zetamac", null)).rejects.toThrow(/invalid_against/);
    for (const against of ["pb", "avg10"]) {
      await expect(pace("custom", against)).rejects.toThrow(/invalid_settings/);
      await expect(pace("custom", against, "null")).rejects.toThrow(/invalid_settings/); // a JSON null
    }
  });

  test("signed-out visitors can't run it, signed-in players and the server can", async () => {
    const r = await db.query(
      `select role, has_function_privilege(role, 'public.sprint_pace(text, text, jsonb)', 'execute') as ok
         from unnest(array['anon', 'authenticated', 'service_role']) as role`,
    );
    expect(r.rows).toEqual([
      { role: "anon", ok: false },
      { role: "authenticated", ok: true },
      { role: "service_role", ok: true },
    ]);
  });
});
