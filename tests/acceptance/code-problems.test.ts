import { beforeEach, describe, expect, test } from "vitest";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { asUser, createDb, makeUser, type Db } from "../db/harness";

// code_problems: the inactive 'code' discipline, a draft -> validated -> approved -> retired lifecycle,
// and hidden tests that no client role can read.

const ROOT = resolve(__dirname, "../..");
let db: Db;

beforeEach(async () => {
  db = await createDb();
}, 180_000);

const TESTS = JSON.stringify({ public: [{ args: [1, 2], expected: 3 }], hidden: [{ args: [5, 5], expected: 10 }] });

async function tableExists() {
  const r = await db.query<{ t: string | null }>(`select to_regclass('public.code_problems')::text as t`);
  return r.rows[0].t !== null;
}

async function addProblem() {
  const r = await db.query<{ id: string }>(
    `insert into code_problems (statement, signature, tests) values ('Add two numbers', 'def add(a, b):', $1::jsonb) returning id`,
    [TESTS],
  );
  return r.rows[0].id;
}

const setStatus = (id: string, status: string) => db.query(`update code_problems set status = $2 where id = $1`, [id, status]);
const statusOf = async (id: string) =>
  (await db.query<{ status: string }>(`select status from code_problems where id = $1`, [id])).rows[0].status;

async function problemAt(status: string) {
  const id = await addProblem();
  for (const s of ["validated", "approved", "retired"]) {
    if ((await statusOf(id)) === status) break;
    await setStatus(id, s);
  }
  expect(await statusOf(id)).toBe(status);
  return id;
}

describe("code_problems", () => {
  test("the code discipline is seeded inactive alongside math and medicine", async () => {
    const r = await db.query<{ id: string; active: boolean }>(`select id, active from disciplines order by id`);
    expect(r.rows).toEqual([
      { id: "code", active: false },
      { id: "math", active: true },
      { id: "medicine", active: false },
    ]);
  });

  test("a new problem defaults to a draft in the code discipline", async () => {
    expect(await tableExists()).toBe(true);
    const id = await addProblem();
    const r = await db.query(`select discipline, status from code_problems where id = $1`, [id]);
    expect(r.rows).toEqual([{ discipline: "code", status: "draft" }]);
  });

  test("status moves only draft -> validated -> approved -> retired", async () => {
    expect(await tableExists()).toBe(true);
    const id = await addProblem();
    for (const s of ["validated", "approved", "retired"]) {
      await setStatus(id, s);
      expect(await statusOf(id)).toBe(s);
    }
  });

  test("skipped, backward, unknown and out-of-retired moves are rejected", async () => {
    expect(await tableExists()).toBe(true);
    const draft = await problemAt("draft");
    await expect(setStatus(draft, "approved")).rejects.toThrow("invalid_status_transition");
    await expect(setStatus(draft, "retired")).rejects.toThrow("invalid_status_transition");
    await expect(setStatus(draft, "published")).rejects.toThrow();
    expect(await statusOf(draft)).toBe("draft");

    const validated = await problemAt("validated");
    await expect(setStatus(validated, "draft")).rejects.toThrow("invalid_status_transition");
    await expect(setStatus(validated, "retired")).rejects.toThrow("invalid_status_transition");

    const approved = await problemAt("approved");
    await expect(setStatus(approved, "validated")).rejects.toThrow("invalid_status_transition");

    const retired = await problemAt("retired");
    await expect(setStatus(retired, "approved")).rejects.toThrow("invalid_status_transition");
    await expect(setStatus(retired, "draft")).rejects.toThrow("invalid_status_transition");
    expect(await statusOf(retired)).toBe("retired");
  });

  test("an update that keeps the status can still edit other columns", async () => {
    expect(await tableExists()).toBe(true);
    const id = await problemAt("validated");
    await db.query(`update code_problems set statement = 'Add two integers', status = 'validated' where id = $1`, [id]);
    const r = await db.query(`select statement, status from code_problems where id = $1`, [id]);
    expect(r.rows).toEqual([{ statement: "Add two integers", status: "validated" }]);
  });

  test("a new problem must start as a draft", async () => {
    expect(await tableExists()).toBe(true);
    await expect(
      db.query(
        `insert into code_problems (statement, signature, tests, status) values ('x', 'def f():', $1::jsonb, 'approved')`,
        [TESTS],
      ),
    ).rejects.toThrow("invalid_status_transition");
  });

  test("tests need public and hidden arrays, and the discipline must be code", async () => {
    expect(await tableExists()).toBe(true);
    const insert = (tests: string, discipline = "code") =>
      db.query(`insert into code_problems (statement, signature, tests, discipline) values ('x', 'def f():', $1::jsonb, $2)`, [
        tests,
        discipline,
      ]);
    await expect(insert(`{"public": []}`)).rejects.toThrow();
    await expect(insert(`{"public": [], "hidden": {}}`)).rejects.toThrow();
    await expect(insert(`{"public": null, "hidden": []}`)).rejects.toThrow();
    await expect(insert(TESTS, "math")).rejects.toThrow();
    await insert(`{"public": [], "hidden": []}`);
  });

  test("no client role can read code_problems, so hidden tests stay hidden", async () => {
    expect(await tableExists()).toBe(true);
    await addProblem();
    const uid = await makeUser(db, "coder");
    await expect(asUser(db, uid, `select tests from code_problems`)).rejects.toThrow(/permission denied/);
    await expect(asUser(db, null, `select tests from code_problems`)).rejects.toThrow(/permission denied/);
    const priv = await db.query(
      `select has_table_privilege('authenticated', 'public.code_problems', 'select') as auth,
              has_table_privilege('anon', 'public.code_problems', 'select') as anon,
              has_table_privilege('service_role', 'public.code_problems', 'select') as svc`,
    );
    expect(priv.rows[0]).toEqual({ auth: false, anon: false, svc: true });
    const n = await db.transaction(async (tx) => {
      await tx.exec(`set local role service_role`);
      return (await tx.query<{ n: number }>(`select count(*)::int as n from code_problems`)).rows[0].n;
    });
    expect(n).toBe(1);
  });

  test("the status trigger function pins its search_path", async () => {
    expect(await tableExists()).toBe(true);
    const r = await db.query<{ cfg: string[] | null }>(
      `select p.proconfig as cfg from pg_trigger t join pg_proc p on p.oid = t.tgfoid
        where t.tgrelid = 'public.code_problems'::regclass and not t.tgisinternal`,
    );
    expect(r.rows.length).toBeGreaterThan(0);
    for (const row of r.rows) expect((row.cfg ?? []).join(",")).toMatch(/search_path=/);
  });

  test("a DB test file covers code_problems", () => {
    expect(existsSync(join(ROOT, "tests/db/code_problems.test.ts"))).toBe(true);
  });
});
