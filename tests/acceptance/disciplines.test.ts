import { beforeEach, describe, expect, test } from "vitest";
import { createDb, makeUser, rpc, seedQuestions, type Db } from "../db/harness";

// Disciplines: math is the only live one; medicine questions must never reach duels or practice.

const MIGRATION = "20261209150000_disciplines.sql";
let db: Db;

beforeEach(async () => {
  db = await createDb({
    // A question that already exists when the disciplines migration runs.
    [MIGRATION]: async (d) => {
      await d.query(`insert into questions (tier, topic, prompt, answer) values (1, 'Algebra', 'legacy question', '1')`);
    },
  });
  await seedQuestions(db, 5, "ranked");
  await seedQuestions(db, 5, "practice");
}, 180_000);

async function hasColumn() {
  const r = await db.query<{ n: number }>(
    `select count(*)::int as n from information_schema.columns
      where table_schema = 'public' and table_name = 'questions' and column_name = 'discipline'`,
  );
  return r.rows[0].n === 1;
}

// Medicine rows use integer answers: the existing answer-format trigger applies to every discipline.
async function addMedicine(pool: "ranked" | "practice", tiers = [1, 2, 3, 4, 5, 6], perTier = 5) {
  for (const t of tiers) {
    for (let i = 1; i <= perTier; i++) {
      await db.query(
        `insert into questions (tier, topic, prompt, answer, solution, pool, discipline)
         values ($1, 'Cardiology', $2, $3, 'because', $4, 'medicine')`,
        [t, `Medicine ${pool} tier ${t} #${i}`, String(9000 + t * 100 + i), pool],
      );
    }
  }
}

const disciplineOf = async (ids: string[]) =>
  (await db.query<{ discipline: string }>(`select discipline from questions where id = any ($1::uuid[])`, [ids])).rows.map(
    (r) => r.discipline,
  );

describe("disciplines", () => {
  test("seeded with math active and medicine inactive", async () => {
    const t = await db.query<{ t: string | null }>(`select to_regclass('public.disciplines')::text as t`);
    expect(t.rows[0].t).not.toBeNull();
    const r = await db.query<{ id: string; active: boolean }>(`select id, active from disciplines order by id`);
    expect(r.rows).toEqual([
      { id: "code", active: false },
      { id: "math", active: true },
      { id: "medicine", active: false },
    ]);
  });

  test("questions.discipline is not null, defaults to math, and existing questions became math", async () => {
    expect(await hasColumn()).toBe(true);
    const col = await db.query<{ is_nullable: string; column_default: string }>(
      `select is_nullable, column_default from information_schema.columns
        where table_schema = 'public' and table_name = 'questions' and column_name = 'discipline'`,
    );
    expect(col.rows[0].is_nullable).toBe("NO");
    expect(col.rows[0].column_default).toContain("math");

    const legacy = await db.query<{ discipline: string }>(`select discipline from questions where prompt = 'legacy question'`);
    expect(legacy.rows).toEqual([{ discipline: "math" }]);

    await db.query(`insert into questions (tier, topic, prompt, answer) values (2, 'x', 'no discipline given', '1')`);
    const fresh = await db.query<{ discipline: string }>(`select discipline from questions where prompt = 'no discipline given'`);
    expect(fresh.rows).toEqual([{ discipline: "math" }]);
  });

  test("an unknown discipline is rejected and math can't be deleted while questions use it", async () => {
    expect(await hasColumn()).toBe(true);
    await expect(
      db.query(`insert into questions (tier, topic, prompt, answer, discipline) values (1, 'x', 'y', '1', 'law')`),
    ).rejects.toThrow();
    await expect(db.query(`delete from disciplines where id = 'math'`)).rejects.toThrow();
  });

  test("answer normalization is unchanged for every discipline", async () => {
    expect(await hasColumn()).toBe(true);
    await expect(
      db.query(`insert into questions (tier, topic, prompt, answer, discipline) values (1, 'x', 'bad math', 'x', 'math')`),
    ).rejects.toThrow("invalid_answer_format");
    await expect(
      db.query(`insert into questions (tier, topic, prompt, answer, discipline) values (1, 'x', 'bad med', 'x', 'medicine')`),
    ).rejects.toThrow("invalid_answer_format");
  });

  test("ranked duels never serve medicine questions", async () => {
    expect(await hasColumn()).toBe(true);
    await addMedicine("ranked");
    for (let i = 0; i < 4; i++) {
      const a = await makeUser(db, `alice${i}`);
      const b = await makeUser(db, `bobby${i}`);
      await rpc(db, a, "join_queue");
      const mid = await rpc<string>(db, b, "join_queue");
      const ids = (await db.query<{ question_id: string }>(`select question_id from match_questions where match_id = $1`, [mid])).rows;
      expect(await disciplineOf(ids.map((r) => r.question_id))).toEqual(["math", "math", "math"]);
    }
  });

  test("a ranked tier with only medicine questions has nothing to serve", async () => {
    expect(await hasColumn()).toBe(true);
    await addMedicine("ranked", [3]);
    await db.query(`update questions set active = false where pool = 'ranked' and tier = 3 and discipline = 'math'`);
    const a = await makeUser(db, "alice");
    const b = await makeUser(db, "bob");
    await rpc(db, a, "join_queue");
    await expect(rpc(db, b, "join_queue")).rejects.toThrow("no_questions_for_tier 3");
  });

  test("practice never serves medicine questions", async () => {
    expect(await hasColumn()).toBe(true);
    await addMedicine("practice", [3], 10);
    const uid = await makeUser(db, "solo");
    for (let i = 0; i < 12; i++) {
      const q = await rpc<{ question_id: string }>(db, uid, "next_practice_question", [3]);
      expect(await disciplineOf([q.question_id])).toEqual(["math"]);
      await rpc(db, uid, "skip_practice_question");
    }
  });

  test("a practice tier with only medicine questions has nothing to serve", async () => {
    expect(await hasColumn()).toBe(true);
    await addMedicine("practice", [2]);
    await db.query(`update questions set active = false where pool = 'practice' and tier = 2 and discipline = 'math'`);
    const uid = await makeUser(db, "solo");
    await expect(rpc(db, uid, "next_practice_question", [2])).rejects.toThrow("no_questions_for_tier 2");
  });

  test("pickers stay locked down with their search_path pinned", async () => {
    const r = await db.query<{ proname: string; secdef: boolean; cfg: string[] | null }>(
      `select p.proname, p.prosecdef as secdef, p.proconfig as cfg from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'private' and p.proname in ('pick_questions', 'pick_practice_question')
        order by p.proname`,
    );
    expect(r.rows.map((x) => [x.proname, x.secdef])).toEqual([
      ["pick_practice_question", true],
      ["pick_questions", false],
    ]);
    for (const row of r.rows) expect((row.cfg ?? []).join(",")).toContain("search_path=public, private, pg_temp");
    const priv = await db.query<{ a: boolean; b: boolean }>(
      `select has_function_privilege('authenticated', 'private.pick_questions(uuid,int,uuid[])', 'execute') as a,
              has_function_privilege('authenticated', 'private.pick_practice_question(uuid,int)', 'execute') as b`,
    );
    expect(priv.rows[0]).toEqual({ a: false, b: false });
  });
});
