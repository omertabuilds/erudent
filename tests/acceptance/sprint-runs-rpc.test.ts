import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import * as erudent from "@/lib/erudent";
import { DEFAULT_SPRINT_SETTINGS, type SprintSettings } from "@/lib/sprint";
import { asUser, createDb, makeUser, type Db } from "../db/harness";

// Sprint history: the caller's ended runs, 20 per page, newest first.

type Run = { date: string; score: number; preset: string; status: string; settings: SprintSettings | null };
type Page = { runs: Run[]; cursor: string | null };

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
      where n.nspname = 'public' and p.proname = 'get_sprint_runs'`,
  );
  expect(r.rows.length, "public.get_sprint_runs exists").toBe(1);
}

const CUSTOM: SprintSettings = { durationSec: 30, ops: { add: { aMin: 2, aMax: 9, bMin: 2, bMax: 9 } } };

/** A moment `micros` microseconds after a fixed second. */
const at = (micros: number) => `2026-01-01T00:00:00.${String(micros).padStart(6, "0")}Z`;

type RunOpts = {
  uid?: string;
  score?: number;
  status?: "pending" | "verified" | "rejected" | "expired";
  preset?: "zetamac" | "custom";
  settings?: SprintSettings;
  ended?: string | null;
};

async function addRun(o: RunOpts = {}) {
  const settings = o.settings ?? DEFAULT_SPRINT_SETTINGS;
  await db.query(
    `insert into sprint_runs (user_id, seed, settings, preset, score, duration_sec, started_at, ended_at, status)
     values ($1, 'seed', $2::text::jsonb, $3, $4, $5, '2025-12-31T00:00:00Z', $6::text::timestamptz, $7)`,
    [
      o.uid ?? me,
      JSON.stringify(settings),
      o.preset ?? "zetamac",
      o.score ?? 0,
      settings.durationSec,
      o.ended === undefined ? at(0) : o.ended,
      o.status ?? "verified",
    ],
  );
}

async function getPage(cursor: string | null = null, uid: string | null = me) {
  const rows = await asUser<{ v: Page }>(db, uid, `select public.get_sprint_runs($1) as v`, [cursor]);
  return rows[0].v;
}

const scores = (p: Page) => p.runs.map((r) => r.score);
const down = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, i) => from - i);

describe("get_sprint_runs", () => {
  test("no runs: an empty list and a null cursor", async () => {
    await requireFn();
    expect(await getPage()).toEqual({ runs: [], cursor: null });
    // the cursor may be left out
    const rows = await asUser<{ v: Page }>(db, me, `select public.get_sprint_runs() as v`);
    expect(rows[0].v).toEqual({ runs: [], cursor: null });
  });

  test("ended runs of the caller only, newest first, with exactly the promised fields", async () => {
    await requireFn();
    const other = await makeUser(db, `other${users++}`);
    await addRun({ score: 2, status: "rejected", ended: "2026-01-02T00:00:00Z" });
    await addRun({ score: 3, status: "expired", ended: "2026-01-03T00:00:00Z", preset: "custom", settings: CUSTOM });
    await addRun({ score: 1, status: "verified", ended: "2026-01-01T00:00:00Z" });
    await addRun({ score: 98, status: "pending", ended: null });
    await addRun({ score: 97, status: "pending", ended: "2026-01-05T00:00:00Z" });
    await addRun({ score: 99, uid: other, ended: "2026-01-04T00:00:00Z" });
    const p = await getPage();
    expect(p.cursor).toBeNull();
    expect(p.runs.map((r) => ({ ...r, date: new Date(r.date).toISOString() }))).toEqual([
      { date: "2026-01-03T00:00:00.000Z", score: 3, preset: "custom", status: "expired", settings: CUSTOM },
      { date: "2026-01-02T00:00:00.000Z", score: 2, preset: "zetamac", status: "rejected", settings: null },
      { date: "2026-01-01T00:00:00.000Z", score: 1, preset: "zetamac", status: "verified", settings: null },
    ]);
  });

  test("exactly 20 rows: one page, null cursor", async () => {
    await requireFn();
    for (let i = 1; i <= 20; i++) await addRun({ score: i, ended: at(i) });
    const p = await getPage();
    expect(scores(p)).toEqual(down(20, 1));
    expect(p.cursor).toBeNull();
  });

  test("21 and 40 rows: a base64 cursor, then the rest, then null", async () => {
    await requireFn();
    // One microsecond apart, so a cursor that rounds would skip or repeat rows.
    for (let i = 1; i <= 21; i++) await addRun({ score: i, ended: at(i) });
    const first = await getPage();
    expect(scores(first)).toEqual(down(21, 2));
    expect(first.cursor).toMatch(/^[A-Za-z0-9+/_-]+={0,2}$/);
    const last = await getPage(first.cursor);
    expect(scores(last)).toEqual([1]);
    expect(last.cursor).toBeNull();

    for (let i = 22; i <= 40; i++) await addRun({ score: i, ended: at(i) });
    const a = await getPage();
    expect(scores(a)).toEqual(down(40, 21));
    const b = await getPage(a.cursor);
    expect(scores(b)).toEqual(down(20, 1));
    expect(b.cursor, "exactly 20 remaining").toBeNull();
  });

  test("equal ended_at values are neither skipped nor repeated", async () => {
    await requireFn();
    for (let i = 1; i <= 45; i++) await addRun({ score: i, ended: at(123_456) });
    const a = await getPage();
    const b = await getPage(a.cursor);
    const c = await getPage(b.cursor);
    expect([a, b, c].map((p) => p.runs.length)).toEqual([20, 20, 5]);
    expect(c.cursor).toBeNull();
    expect([...scores(a), ...scores(b), ...scores(c)].sort((x, y) => y - x)).toEqual(down(45, 1));
  });

  test("a malformed cursor raises invalid_cursor", async () => {
    await requireFn();
    const bad = ["", "%%% not base64 %%%", "abc", btoa("hello"), btoa("2026|nope"), "/////w==", "AAAA"];
    for (const cursor of bad) {
      await expect(getPage(cursor), JSON.stringify(cursor)).rejects.toThrow(/invalid_cursor/);
    }
    expect(erudent.friendlyError(new Error("invalid_cursor"))).not.toBe(erudent.friendlyError(new Error("zzz")));
  });

  test("signed out is refused", async () => {
    await requireFn();
    await expect(getPage(null, null)).rejects.toThrow(/permission denied/);
    // a signed-in role with no user behind it
    const noUser = db.transaction(async (tx) => {
      await tx.query(`select set_config('request.jwt.claim.sub', '', true)`);
      await tx.exec(`set local role authenticated`);
      await tx.query(`select public.get_sprint_runs()`);
    });
    await expect(noUser).rejects.toThrow(/not_signed_in/);
  });

  test("api.sprintRuns calls the function", async () => {
    const fn = (erudent.api as unknown as Record<string, unknown>).sprintRuns;
    expect(typeof fn).toBe("function");
    const calls: unknown[][] = [];
    const page = { runs: [], cursor: null };
    const sb = {
      rpc: async (...args: unknown[]) => {
        calls.push(args);
        return { data: page, error: null };
      },
    };
    const sprintRuns = fn as (...args: unknown[]) => Promise<unknown>;
    expect(await sprintRuns(sb, null)).toEqual(page);
    await sprintRuns(sb, "abcd");
    expect(calls).toEqual([
      ["get_sprint_runs", { p_cursor: null }],
      ["get_sprint_runs", { p_cursor: "abcd" }],
    ]);
  });

  test("the README documents it", () => {
    expect(readFileSync(join(__dirname, "../../supabase/README.md"), "utf8")).toContain("get_sprint_runs");
  });
});
