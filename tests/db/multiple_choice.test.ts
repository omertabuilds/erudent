import { beforeEach, describe, expect, test } from "vitest";
import { createDb, type Db } from "./harness";

// Multiple-choice questions: 4–5 string options, answer = 1-based index of the best one.

let db: Db;

beforeEach(async () => {
  db = await createDb();
});

const insert = (discipline: string, answer: string, choices: unknown) =>
  db.query(
    `insert into questions (tier, topic, prompt, answer, pool, discipline, choices, active)
     values (2, 'Genetics', 'q', $1, 'practice', $2, $3::jsonb, false)`,
    [answer, discipline, choices === null ? null : JSON.stringify(choices)],
  );

describe("multiple choice", () => {
  test("accepts 4–5 options with an in-range answer index", async () => {
    await insert("medicine", "2", ["a", "b", "c", "d"]);
    await insert("medicine", "5", ["a", "b", "c", "d", "e"]);
    const r = await db.query<{ answer: string }>(`select answer from questions order by answer`);
    expect(r.rows.map((x) => x.answer)).toEqual(["2", "5"]);
  });

  test("rejects bad shapes and out-of-range answers", async () => {
    await expect(insert("medicine", "1", ["a", "b", "c"])).rejects.toThrow(/questions_choices_shape/);
    await expect(insert("medicine", "1", ["a", "b", "c", "d", "e", "f"])).rejects.toThrow(/questions_choices_shape/);
    await expect(insert("medicine", "5", ["a", "b", "c", "d"])).rejects.toThrow(/questions_choices_shape/);
    await expect(insert("medicine", "0", ["a", "b", "c", "d"])).rejects.toThrow(/questions_choices_shape/);
    await expect(insert("medicine", "1/2", ["a", "b", "c", "d"])).rejects.toThrow(/questions_choices_shape/);
    await expect(insert("medicine", "1", ["a", "b", "", "d"])).rejects.toThrow(/questions_choices_shape/);
    await expect(insert("medicine", "1", ["a", 2, "c", "d"])).rejects.toThrow(/questions_choices_shape/);
    await expect(insert("medicine", "1", { a: 1 })).rejects.toThrow(/questions_choices_shape/);
  });

  test("medicine must be multiple choice; math may stay typed-answer", async () => {
    await expect(insert("medicine", "1", null)).rejects.toThrow(/questions_medicine_is_multiple_choice/);
    await insert("math", "3/4", null);
  });
});
