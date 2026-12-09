import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import { randomUUID } from "node:crypto";
import { asUser, createDb, type Db } from "./harness";
import { makeProblem } from "./code-helpers";

// Code problem bank (T-58): lifecycle, ranked-needs-approval, immutable versions, server-only access.

let db: Db;
let fresh: Db;

beforeAll(async () => {
  // Like a real Supabase project: new public tables are open to browser roles until a migration closes them.
  fresh = await createDb({
    "20261105000000_core.sql": async (d) => {
      await d.exec(`alter default privileges in schema public grant all on tables to anon, authenticated`);
    },
  });
});

beforeEach(async () => {
  db = await createDb();
});

async function approver(d: Db) {
  const uid = randomUUID();
  await d.query(`insert into auth.users (id) values ($1)`, [uid]);
  return uid;
}

const statusOf = async (id: string) =>
  (await db.query<{ status: string; pool: string; approved_by: string | null }>(
    `select status, pool, approved_by from code_problems where id = $1`,
    [id],
  )).rows[0];

describe("code problems", () => {
  test("start as draft practice problems in the code discipline", async () => {
    const id = await makeProblem(db, "sum-it");
    const r = await db.query(`select status, pool, discipline, mode, rating from code_problems where id = $1`, [id]);
    expect(r.rows[0]).toEqual({ status: "draft", pool: "practice", discipline: "code", mode: "algo", rating: 1200 });
    await expect(
      db.query(`insert into code_problems (slug, title, difficulty, status) values ('x-y', 't', 'easy', 'approved')`),
    ).rejects.toThrow(/must_start_as_draft/);
  });

  test("draft → validated needs a passing validator report", async () => {
    const bad = await makeProblem(db, "bad-one", false);
    await expect(db.query(`update code_problems set status = 'validated' where id = $1`, [bad])).rejects.toThrow(
      /not_validated/,
    );
    const good = await makeProblem(db, "good-one", true);
    await db.query(`update code_problems set status = 'validated' where id = $1`, [good]);
    expect((await statusOf(good)).status).toBe("validated");
  });

  test("approval needs a person, and only approved problems can be ranked", async () => {
    const id = await makeProblem(db, "rank-me");
    await expect(db.query(`update code_problems set pool = 'ranked' where id = $1`, [id])).rejects.toThrow();
    await expect(db.query(`update code_problems set status = 'approved' where id = $1`, [id])).rejects.toThrow(
      /bad_transition/,
    );
    await db.query(`update code_problems set status = 'validated' where id = $1`, [id]);
    await expect(db.query(`update code_problems set status = 'approved' where id = $1`, [id])).rejects.toThrow();
    const who = await approver(db);
    await db.query(`update code_problems set status = 'approved', approved_by = $2, pool = 'ranked' where id = $1`, [id, who]);
    expect(await statusOf(id)).toEqual({ status: "approved", pool: "ranked", approved_by: who });
  });

  test("retiring drops approval and leaves ranked; retired goes back only to draft", async () => {
    const id = await makeProblem(db, "old-one");
    const who = await approver(db);
    await db.query(`update code_problems set status = 'validated' where id = $1`, [id]);
    await db.query(`update code_problems set status = 'approved', approved_by = $2, pool = 'ranked' where id = $1`, [id, who]);
    await db.query(`update code_problems set status = 'retired', retired_reason = 'too easy' where id = $1`, [id]);
    expect(await statusOf(id)).toEqual({ status: "retired", pool: "practice", approved_by: null });
    await expect(db.query(`update code_problems set status = 'validated' where id = $1`, [id])).rejects.toThrow(
      /bad_transition/,
    );
    await db.query(`update code_problems set status = 'draft' where id = $1`, [id]);
    expect((await statusOf(id)).status).toBe("draft");
  });

  test("a new current version sends an approved problem back to draft", async () => {
    const id = await makeProblem(db, "edit-me");
    const who = await approver(db);
    await db.query(`update code_problems set status = 'validated' where id = $1`, [id]);
    await db.query(`update code_problems set status = 'approved', approved_by = $2, pool = 'ranked' where id = $1`, [id, who]);
    await db.query(
      `insert into code_problem_versions (problem_id, version, statement, reference_solution) values ($1, 2, 'v2', 'x')`,
      [id],
    );
    await db.query(`update code_problems set current_version = 2 where id = $1`, [id]);
    expect(await statusOf(id)).toEqual({ status: "draft", pool: "practice", approved_by: null });
  });

  test("versions are immutable except for their validation report", async () => {
    const id = await makeProblem(db, "frozen");
    await expect(
      db.query(`update code_problem_versions set statement = 'changed' where problem_id = $1`, [id]),
    ).rejects.toThrow(/immutable/);
    await db.query(`update code_problem_versions set validation = '{"ok":false}' where problem_id = $1`, [id]);
  });

  test("examples are public and everything else is hidden", async () => {
    const id = await makeProblem(db, "vis");
    await expect(
      db.query(
        `insert into code_problem_tests (problem_id, version, ordinal, visibility, kind, args, expected) values ($1, 1, 9, 'public', 'edge', '[]', '0')`,
        [id],
      ),
    ).rejects.toThrow();
    await expect(
      db.query(
        `insert into code_problem_tests (problem_id, version, ordinal, visibility, kind, args, expected) values ($1, 1, 9, 'hidden', 'example', '[]', '0')`,
        [id],
      ),
    ).rejects.toThrow();
  });

  test("browser roles can't read problems, versions or tests", async () => {
    await makeProblem(fresh, "secret");
    const uid = await approver(fresh);
    for (const t of ["code_problems", "code_problem_versions", "code_problem_tests"]) {
      await expect(asUser(fresh, uid, `select * from public.${t}`)).rejects.toThrow(/permission denied/);
      await expect(asUser(fresh, null, `select * from public.${t}`)).rejects.toThrow(/permission denied/);
    }
  });
});
