import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { toQuestionRow, type MedicineQuestionFile } from "../../src/lib/medicine";
import { createDb, makeUser, rpc, seedQuestions } from "./harness";

// The whole v0 bank loads cleanly into the real schema, and none of it reaches math practice.

test("medicine bank v0 loads and stays out of math practice", async () => {
  const db = await createDb();
  const bank = JSON.parse(readFileSync(join(__dirname, "../../supabase/questions/medicine-practice-v0.json"), "utf8")) as {
    questions: MedicineQuestionFile[];
  };
  for (const q of bank.questions) {
    const r = toQuestionRow({ ...q, Status: "Approved" }); // even if active
    await db.query(
      `insert into questions (notion_id, discipline, pool, tier, topic, subtopic, prompt, choices, answer, solution, active)
       values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11)`,
      [r.notion_id, r.discipline, r.pool, r.tier, r.topic, r.subtopic, r.prompt, JSON.stringify(r.choices), r.answer, r.solution, r.active],
    );
  }
  const n = await db.query<{ n: number }>(`select count(*)::int n from questions where discipline = 'medicine'`);
  expect(n.rows[0].n).toBe(60);

  await seedQuestions(db, 2, "practice");
  const uid = await makeUser(db, "alice");
  for (let i = 0; i < 6; i++) {
    const q = await rpc<{ question_id: string }>(db, uid, "next_practice_question", [2, null, null]);
    const d = await db.query<{ discipline: string }>(`select discipline from questions where id = $1`, [q.question_id]);
    expect(d.rows[0].discipline).toBe("math");
    await rpc(db, uid, "skip_practice_question");
  }
});
