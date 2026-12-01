import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import * as erudent from "@/lib/erudent";
import type { SprintAnswer, SprintRun } from "@/lib/erudent";
import { asUser, createDb, makeUser, type Db } from "../db/harness";

// Sprint: when a run ended, the expired status, and what each answered problem was.

const ROOT = join(__dirname, "../..");
const DENIED = /permission denied|row-level security/;
const STATUSES = ["pending", "verified", "rejected", "expired"];

describe("sprint types and docs", () => {
  test("the app lists the four statuses", () => {
    const mod = erudent as unknown as Record<string, unknown>;
    expect(mod.SPRINT_RUN_STATUSES).toEqual(STATUSES);
  });

  test("the app's row types have the new columns", () => {
    // The shapes are checked by tsc.
    const run: Pick<SprintRun, "ended_at" | "status"> = { ended_at: null, status: "expired" };
    const empty: Pick<SprintAnswer, "op" | "display"> = { op: null, display: null };
    const filled: Pick<SprintAnswer, "op" | "display"> = { op: "mul", display: "6 x 7" };
    expect([run.ended_at, run.status, empty.op, filled.op]).toEqual([null, "expired", null, "mul"]);
    expect(readFileSync(join(ROOT, "src/lib/erudent.ts"), "utf8")).toMatch(/\bended_at\b/);
  });

  test("the README's Sprint section covers the additions, the first migration is untouched", () => {
    const readme = readFileSync(join(ROOT, "supabase/README.md"), "utf8").replace(/\r\n/g, "\n");
    const start = readme.indexOf("**Sprint:**");
    expect(start).toBeGreaterThan(-1);
    const section = readme.slice(start).split(/\n## /)[0];
    for (const word of ["ended_at", "expired", "`op`", "`display`"]) expect(section).toContain(word);
    const first = readFileSync(join(ROOT, "supabase/migrations/20261130120000_sprint_runs.sql"), "utf8");
    expect(first).not.toMatch(/ended_at|expired/);
  });
});

describe("sprint ended_at, op, display and expired", () => {
  let db: Db;

  // One database for all tests here; each test makes its own players.
  beforeAll(async () => {
    db = await createDb();
  }, 180_000);

  /** Fails as an assertion (not a SQL error) while the new columns don't exist. */
  async function requireColumns() {
    const r = await db.query<{ col: string; data_type: string; is_nullable: string; column_default: string | null }>(
      `select table_name || '.' || column_name as col, data_type, is_nullable, column_default
         from information_schema.columns
        where table_schema = 'public'
          and ((table_name = 'sprint_runs' and column_name = 'ended_at')
            or (table_name = 'sprint_answers' and column_name in ('op', 'display')))
        order by 1`,
    );
    const nullable = { is_nullable: "YES", column_default: null };
    expect(r.rows).toEqual([
      { col: "sprint_answers.display", data_type: "text", ...nullable },
      { col: "sprint_answers.op", data_type: "text", ...nullable },
      { col: "sprint_runs.ended_at", data_type: "timestamp with time zone", ...nullable },
    ]);
  }

  async function addRun(uid: string) {
    const r = await db.query<{ id: string }>(
      `insert into sprint_runs (user_id, seed, settings, preset, duration_sec)
       values ($1, 'seed', '{"durationSec":120,"ops":{}}'::jsonb, 'zetamac', 120) returning id`,
      [uid],
    );
    return r.rows[0].id;
  }

  const addAnswer = (run: string, index: number, op: string | null, display: string | null) =>
    db.query(
      `insert into sprint_answers (run_id, problem_index, typed_value, correct, t_ms, op, display)
       values ($1, $2, '42', true, 900, $3, $4)`,
      [run, index, op, display],
    );

  test("the new columns exist and are nullable", async () => {
    await requireColumns();
  });

  test("the four statuses are accepted without ended_at, others are rejected", async () => {
    await requireColumns();
    const run = await addRun(await makeUser(db, "statususer"));
    const read = async () =>
      (await db.query(`select status, ended_at from sprint_runs where id = $1`, [run])).rows[0];
    expect(await read()).toEqual({ status: "pending", ended_at: null });
    for (const s of STATUSES) {
      const err = await db
        .query(`update sprint_runs set status = $2 where id = $1`, [run, s])
        .then(() => null, (e: Error) => e.message);
      expect(err, s).toBeNull();
      expect(await read()).toEqual({ status: s, ended_at: null });
    }
    for (const s of ["cheated", "Expired", ""]) {
      await expect(db.query(`update sprint_runs set status = $2 where id = $1`, [run, s]), s).rejects.toThrow(
        /check constraint/,
      );
    }
  });

  test("op accepts only the four operations, or nothing", async () => {
    await requireColumns();
    const run = await addRun(await makeUser(db, "opuser"));
    const ok: (string | null)[] = ["add", "sub", "mul", "div", null];
    for (const [i, op] of ok.entries()) await addAnswer(run, i, op, op && "6 x 7");
    const r = await db.query<{ op: string | null }>(
      `select op from sprint_answers where run_id = $1 order by problem_index`,
      [run],
    );
    expect(r.rows.map((x) => x.op)).toEqual(ok);
    for (const op of ["pow", "ADD", ""]) {
      await expect(addAnswer(run, 99, op, null), op).rejects.toThrow(/check constraint/);
    }
  });

  test("history has its index and the earlier indexes stay", async () => {
    const r = await db.query<{ indexdef: string }>(
      `select indexdef from pg_indexes where schemaname = 'public' and tablename = 'sprint_runs'`,
    );
    const defs = r.rows.map((x) => x.indexdef);
    for (const cols of [
      "(user_id, ended_at DESC, id DESC)",
      "(user_id, submitted_at DESC)",
      "(user_id, preset, score DESC)",
    ]) {
      expect(defs.filter((d) => d.endsWith(cols)), cols).toHaveLength(1);
    }
  });

  test("the browser reads its own new columns, not others', and can't write them", async () => {
    await requireColumns();
    const a = await makeUser(db, "readera");
    const b = await makeUser(db, "readerb");
    const run = await addRun(a);
    await addAnswer(run, 0, "mul", "6 x 7");
    const runs = `select ended_at from public.sprint_runs`;
    const answers = `select op, display from public.sprint_answers`;
    expect(await asUser(db, a, runs)).toEqual([{ ended_at: null }]);
    expect(await asUser(db, a, answers)).toEqual([{ op: "mul", display: "6 x 7" }]);
    expect(await asUser(db, b, runs)).toEqual([]);
    expect(await asUser(db, b, answers)).toEqual([]);

    for (const sql of [
      `update public.sprint_runs set ended_at = '2026-01-01T00:00:00Z' where id = $1`,
      `update public.sprint_runs set status = 'expired' where id = $1`,
      `update public.sprint_answers set op = 'add' where run_id = $1`,
      `update public.sprint_answers set display = 'x' where run_id = $1`,
      `insert into public.sprint_answers (run_id, problem_index, correct, t_ms, op, display) values ($1, 1, true, 1, 'add', 'x')`,
    ]) {
      for (const uid of [a, null]) {
        await expect(asUser(db, uid, sql, [run]), sql).rejects.toThrow(DENIED);
      }
    }
  });
});
