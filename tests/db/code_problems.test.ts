import { beforeEach, describe, expect, test } from "vitest";
import { asUser, createDb, makeUser, type Db } from "./harness";

// code_problems: inactive 'code' discipline, status lifecycle trigger, service_role only.

let db: Db;

beforeEach(async () => {
  db = await createDb();
}, 180_000);

const TESTS = JSON.stringify({ public: [{ args: [2, 3], expected: 5 }], hidden: [{ args: [10, -4], expected: 6 }] });

async function addProblem() {
  const r = await db.query<{ id: string }>(
    `insert into code_problems (statement, signature, tests) values ('Sum', 'def add(a, b):', $1::jsonb) returning id`,
    [TESTS],
  );
  return r.rows[0].id;
}

const setStatus = (id: string, status: string) => db.query(`update code_problems set status = $2 where id = $1`, [id, status]);
const statusOf = async (id: string) =>
  (await db.query<{ status: string }>(`select status from code_problems where id = $1`, [id])).rows[0].status;

async function problemAt(status: "draft" | "validated" | "approved" | "retired") {
  const id = await addProblem();
  const path = ["validated", "approved", "retired"];
  for (const s of path.slice(0, ["draft", ...path].indexOf(status))) await setStatus(id, s);
  expect(await statusOf(id)).toBe(status);
  return id;
}

describe("code_problems", () => {
  test("the code discipline exists and is inactive", async () => {
    const r = await db.query(`select name, active from disciplines where id = 'code'`);
    expect(r.rows).toEqual([{ name: "Code", active: false }]);
  });

  test("defaults to a draft in the code discipline", async () => {
    const id = await addProblem();
    const r = await db.query(`select discipline, status from code_problems where id = $1`, [id]);
    expect(r.rows).toEqual([{ discipline: "code", status: "draft" }]);
  });

  test("the full lifecycle works", async () => {
    const id = await addProblem();
    for (const s of ["validated", "approved", "retired"]) {
      await setStatus(id, s);
      expect(await statusOf(id)).toBe(s);
    }
  });

  test("skipped, backward, unknown and out-of-retired moves are rejected", async () => {
    const draft = await problemAt("draft");
    await expect(setStatus(draft, "approved")).rejects.toThrow("invalid_status_transition");
    await expect(setStatus(draft, "retired")).rejects.toThrow("invalid_status_transition");
    await expect(setStatus(draft, "published")).rejects.toThrow();
    expect(await statusOf(draft)).toBe("draft");

    const validated = await problemAt("validated");
    await expect(setStatus(validated, "draft")).rejects.toThrow("invalid_status_transition");
    await expect(setStatus(validated, "retired")).rejects.toThrow("invalid_status_transition");

    const approved = await problemAt("approved");
    await expect(setStatus(approved, "draft")).rejects.toThrow("invalid_status_transition");
    await expect(setStatus(approved, "validated")).rejects.toThrow("invalid_status_transition");

    const retired = await problemAt("retired");
    for (const s of ["draft", "validated", "approved"]) {
      await expect(setStatus(retired, s)).rejects.toThrow("invalid_status_transition");
    }
    expect(await statusOf(retired)).toBe("retired");
  });

  test("a no-op status update can still edit the statement", async () => {
    const id = await problemAt("approved");
    await db.query(`update code_problems set statement = 'Sum two ints', status = 'approved' where id = $1`, [id]);
    await db.query(`update code_problems set signature = 'def add(a: int, b: int):' where id = $1`, [id]);
    const r = await db.query(`select statement, signature, status from code_problems where id = $1`, [id]);
    expect(r.rows).toEqual([{ statement: "Sum two ints", signature: "def add(a: int, b: int):", status: "approved" }]);
  });

  test("a non-draft insert is rejected", async () => {
    for (const s of ["validated", "approved", "retired"]) {
      await expect(
        db.query(`insert into code_problems (statement, signature, tests, status) values ('x', 'def f():', $1::jsonb, $2)`, [
          TESTS,
          s,
        ]),
      ).rejects.toThrow("invalid_status_transition");
    }
  });

  test("malformed tests JSON and a non-code discipline are rejected", async () => {
    const insert = (tests: string, discipline = "code") =>
      db.query(`insert into code_problems (statement, signature, tests, discipline) values ('x', 'def f():', $1::jsonb, $2)`, [
        tests,
        discipline,
      ]);
    await expect(insert(`{"public": []}`)).rejects.toThrow();
    await expect(insert(`{"public": [], "hidden": {"a": 1}}`)).rejects.toThrow();
    await expect(insert(`{"public": "x", "hidden": []}`)).rejects.toThrow();
    await expect(insert(TESTS, "math")).rejects.toThrow();
    await expect(insert(TESTS, "medicine")).rejects.toThrow();
    await insert(`{"public": [], "hidden": []}`);
  });

  test("authenticated and anon can't read, service_role can", async () => {
    await addProblem();
    const uid = await makeUser(db, "coder");
    await expect(asUser(db, uid, `select * from code_problems`)).rejects.toThrow(/permission denied/);
    await expect(asUser(db, null, `select * from code_problems`)).rejects.toThrow(/permission denied/);
    const n = await db.transaction(async (tx) => {
      await tx.exec(`set local role service_role`);
      return (await tx.query<{ n: number }>(`select count(*)::int as n from code_problems`)).rows[0].n;
    });
    expect(n).toBe(1);
  });

  test("the trigger function pins search_path and isn't executable by clients", async () => {
    const r = await db.query<{ cfg: string[] | null; a: boolean; b: boolean }>(
      `select p.proconfig as cfg,
              has_function_privilege('authenticated', p.oid, 'execute') as a,
              has_function_privilege('anon', p.oid, 'execute') as b
         from pg_trigger t join pg_proc p on p.oid = t.tgfoid
        where t.tgrelid = 'public.code_problems'::regclass and not t.tgisinternal`,
    );
    expect(r.rows).toHaveLength(1);
    expect((r.rows[0].cfg ?? []).join(",")).toMatch(/search_path=/);
    expect([r.rows[0].a, r.rows[0].b]).toEqual([false, false]);
  });
});
