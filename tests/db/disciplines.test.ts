import { beforeEach, describe, expect, test } from "vitest";
import { createDb, makeUser, rpc, seedQuestions, type Db } from "./harness";
import { DISCIPLINES } from "../../src/lib/disciplines";

// Disciplines: every question has one; duels and practice only serve math for now.

let db: Db;

beforeEach(async () => {
  db = await createDb();
});

describe("disciplines", () => {
  test("the database lists every discipline the app knows", async () => {
    const r = await db.query<{ id: string }>(`select id from disciplines order by sort_order`);
    expect(r.rows.map((x) => x.id)).toEqual(DISCIPLINES.map((d) => d.id));
  });

  test("questions default to math and reject unknown disciplines", async () => {
    await db.query(`insert into questions (tier, topic, prompt, answer) values (1, 'x', 'no discipline given', '1')`);
    const r = await db.query<{ discipline: string }>(`select discipline from questions where prompt = 'no discipline given'`);
    expect(r.rows[0].discipline).toBe("math");
    await expect(
      db.query(`insert into questions (tier, topic, prompt, answer, discipline) values (1, 'x', 'y', '1', 'alchemy')`),
    ).rejects.toThrow();
  });

  test("the migration is safe to run twice", async () => {
    const { readFileSync, readdirSync } = await import("node:fs");
    const { join } = await import("node:path");
    const dir = join(__dirname, "../../supabase/migrations");
    const file = readdirSync(dir).find((f) => f.endsWith("_disciplines.sql"))!;
    await db.exec(readFileSync(join(dir, file), "utf8"));
  });

  test("ranked duels and practice never serve a non-math question", async () => {
    await db.query(`insert into disciplines (id, name) values ('testsubject', 'Test') on conflict do nothing`);
    // Only non-math questions in the ranked + practice pools...
    for (const pool of ["ranked", "practice"]) {
      for (let t = 1; t <= 6; t++) {
        await db.query(
          `insert into questions (tier, topic, prompt, answer, pool, discipline) values ($1, 'x', 'other', '1', $2, 'testsubject')`,
          [t, pool],
        );
      }
    }
    const a = await makeUser(db, "alice");
    const b = await makeUser(db, "bobby");
    await rpc(db, a, "join_queue");
    await expect(rpc(db, b, "join_queue")).rejects.toThrow(/no_questions_for_tier/);
    await expect(rpc(db, a, "next_practice_question", [3, null, null])).rejects.toThrow(/no_questions_for_tier/);

    // ...then math questions arrive, and only those are served.
    await seedQuestions(db, 3, "ranked");
    await seedQuestions(db, 3, "practice");
    const q = await rpc<{ question_id: string }>(db, a, "next_practice_question", [3, null, null]);
    const d = await db.query<{ discipline: string }>(`select discipline from questions where id = $1`, [q.question_id]);
    expect(d.rows[0].discipline).toBe("math");
  });
});
