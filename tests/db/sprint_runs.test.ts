import { beforeEach, describe, expect, test } from "vitest";
import { asUser, createDb, makeUser, type Db } from "./harness";

// Sprint storage rules that come from keys: runs go with their player, one answer per problem.

let db: Db;

// PGlite setup can exceed 60 s on a busy machine.
beforeEach(async () => {
  db = await createDb();
}, 180_000);

async function addRun(uid: string) {
  const r = await db.query<{ id: string }>(
    `insert into sprint_runs (user_id, seed, settings, preset, duration_sec)
     values ($1, 'seed', '{"durationSec":120,"ops":{}}'::jsonb, 'zetamac', 120) returning id`,
    [uid],
  );
  return r.rows[0].id;
}

const addAnswer = (run: string, index: number, value = "42") =>
  db.query(
    `insert into sprint_answers (run_id, problem_index, typed_value, correct, t_ms) values ($1, $2, $3, true, 900)`,
    [run, index, value],
  );

describe("sprint runs", () => {
  test("deleting a profile removes its runs and answers, and nobody else's", async () => {
    const a = await makeUser(db, "alice");
    const b = await makeUser(db, "bob");
    await addAnswer(await addRun(a), 0);
    const runB = await addRun(b);
    await addAnswer(runB, 0);

    await db.query(`delete from profiles where id = $1`, [a]);

    expect((await db.query(`select id from sprint_runs`)).rows).toEqual([{ id: runB }]);
    expect((await db.query(`select run_id from sprint_answers`)).rows).toEqual([{ run_id: runB }]);
  });

  test("a second answer to the same problem is rejected, the first one stays", async () => {
    const a = await makeUser(db, "alice");
    const run = await addRun(a);
    await addAnswer(run, 0, "42");
    await expect(addAnswer(run, 0, "43")).rejects.toThrow(/duplicate key/);
    await addAnswer(run, 1); // another problem, same run
    await addAnswer(await addRun(a), 0); // same problem, another run

    const rows = await asUser(
      db,
      a,
      `select problem_index, typed_value from public.sprint_answers where run_id = $1 order by 1`,
      [run],
    );
    expect(rows).toEqual([
      { problem_index: 0, typed_value: "42" },
      { problem_index: 1, typed_value: "42" },
    ]);
  });

  test("a run can be pending, verified, rejected or expired, nothing else", async () => {
    const run = await addRun(await makeUser(db, "alice"));
    const setStatus = (s: string) =>
      db.query<{ status: string }>(`update sprint_runs set status = $2 where id = $1 returning status`, [run, s]);
    for (const s of ["pending", "verified", "rejected", "expired"]) {
      expect((await setStatus(s)).rows).toEqual([{ status: s }]);
    }
    await expect(setStatus("cheated")).rejects.toThrow(/sprint_runs_status_check/);
  });

  test("an answer's op is add, sub, mul, div or empty, nothing else", async () => {
    const run = await addRun(await makeUser(db, "alice"));
    await addAnswer(run, 0);
    const setOp = (op: string | null) =>
      db.query<{ op: string | null }>(`update sprint_answers set op = $2 where run_id = $1 returning op`, [run, op]);
    for (const op of ["add", "sub", "mul", "div", null]) {
      expect((await setOp(op)).rows).toEqual([{ op }]);
    }
    await expect(setOp("pow")).rejects.toThrow(/check constraint/);
  });

  test("the browser can't write ended_at, op or display, even on its own rows", async () => {
    const a = await makeUser(db, "alice");
    const run = await addRun(a);
    await addAnswer(run, 0);
    for (const sql of [
      `update public.sprint_runs set ended_at = now() where id = $1`,
      `update public.sprint_answers set op = 'add' where run_id = $1`,
      `update public.sprint_answers set display = 'x' where run_id = $1`,
    ]) {
      for (const uid of [a, null]) {
        await expect(asUser(db, uid, sql, [run]), sql).rejects.toThrow(/permission denied|row-level security/);
      }
    }
  });
});
