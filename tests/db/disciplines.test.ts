import { beforeEach, describe, expect, test } from "vitest";
import { createDb, makeUser, rpc, seedQuestions, type Db } from "./harness";

// Disciplines: only math is served by duels and practice.

let db: Db;

beforeEach(async () => {
  db = await createDb({
    "20261209150000_disciplines.sql": async (d) => {
      await d.query(`insert into questions (tier, topic, prompt, answer) values (1, 'Algebra', 'pre-existing', '1')`);
    },
  });
  await seedQuestions(db, 5, "ranked");
  await seedQuestions(db, 5, "practice");
}, 180_000);

// Medicine rows still need integer answers: the answer-format trigger applies to every discipline.
async function addMedicine(pool: "ranked" | "practice", tiers: number[], perTier = 5) {
  for (const t of tiers) {
    for (let i = 1; i <= perTier; i++) {
      await db.query(
        `insert into questions (tier, topic, prompt, answer, pool, discipline)
         values ($1, 'Anatomy', $2, $3, $4, 'medicine')`,
        [t, `med ${pool} ${t} ${i}`, String(7 + i), pool],
      );
    }
  }
}

const disciplineOf = async (ids: string[]) =>
  (await db.query<{ discipline: string }>(`select discipline from questions where id = any ($1::uuid[])`, [ids])).rows.map(
    (r) => r.discipline,
  );

describe("disciplines", () => {
  test("math is active and medicine inactive", async () => {
    const r = await db.query<{ id: string; name: string; active: boolean }>(`select id, name, active from disciplines order by id`);
    expect(r.rows).toEqual([
      { id: "code", name: "Code", active: false },
      { id: "math", name: "Math", active: true },
      { id: "medicine", name: "Medicine", active: false },
    ]);
  });

  test("existing and new questions default to math", async () => {
    const old = await db.query<{ discipline: string }>(`select discipline from questions where prompt = 'pre-existing'`);
    expect(old.rows).toEqual([{ discipline: "math" }]);
    await db.query(`insert into questions (tier, topic, prompt, answer) values (1, 'x', 'no discipline given', '1')`);
    const r = await db.query<{ discipline: string }>(`select discipline from questions where prompt = 'no discipline given'`);
    expect(r.rows).toEqual([{ discipline: "math" }]);
  });

  test("an unknown discipline is rejected", async () => {
    await expect(
      db.query(`insert into questions (tier, topic, prompt, answer, discipline) values (1, 'x', 'y', '1', 'law')`),
    ).rejects.toThrow();
  });

  test("math can't be deleted while questions use it", async () => {
    await expect(db.query(`delete from disciplines where id = 'math'`)).rejects.toThrow();
  });

  test("ranked duels never serve medicine questions", async () => {
    await addMedicine("ranked", [1, 2, 3, 4, 5, 6]);
    for (let i = 0; i < 4; i++) {
      const a = await makeUser(db, `alice${i}`);
      const b = await makeUser(db, `bobby${i}`);
      await rpc(db, a, "join_queue");
      const mid = await rpc<string>(db, b, "join_queue");
      const ids = (await db.query<{ question_id: string }>(`select question_id from match_questions where match_id = $1`, [mid])).rows;
      expect(await disciplineOf(ids.map((r) => r.question_id))).toEqual(["math", "math", "math"]);
    }
  });

  test("practice never serves medicine questions", async () => {
    await addMedicine("practice", [3], 10);
    const uid = await makeUser(db, "solo");
    for (let i = 0; i < 12; i++) {
      const q = await rpc<{ question_id: string }>(db, uid, "next_practice_question", [3]);
      expect(await disciplineOf([q.question_id])).toEqual(["math"]);
      await rpc(db, uid, "skip_practice_question");
    }
  });

  test("a ranked tier with only medicine questions fails with no_questions_for_tier", async () => {
    await addMedicine("ranked", [3]);
    await db.query(`update questions set active = false where pool = 'ranked' and tier = 3 and discipline = 'math'`);
    const a = await makeUser(db, "alice");
    const b = await makeUser(db, "bob");
    await rpc(db, a, "join_queue");
    await expect(rpc(db, b, "join_queue")).rejects.toThrow("no_questions_for_tier 3");
  });

  test("a practice tier with only medicine questions fails with no_questions_for_tier", async () => {
    await addMedicine("practice", [2]);
    await db.query(`update questions set active = false where pool = 'practice' and tier = 2 and discipline = 'math'`);
    const uid = await makeUser(db, "solo");
    await expect(rpc(db, uid, "next_practice_question", [2])).rejects.toThrow("no_questions_for_tier 2");
  });
});
