import { beforeAll, describe, expect, test } from "vitest";
import { createDb, makeUser, rpc, seedQuestions, startedAgo, type Db } from "./harness";

// Multiple-choice questions: choices is a jsonb array of 4–5 options, answers are strict 1-based indexes.
// Free-text questions (choices null) keep the integer/fraction normalization.

type Result = { status: string; correct?: boolean; answer?: string };

const FOUR = JSON.stringify(["w", "x", "y", "z"]);
const FIVE = JSON.stringify(["v", "w", "x", "y", "z"]);

let db: Db;

beforeAll(async () => {
  db = await createDb();
  await seedQuestions(db);
}, 180_000);

async function norm(choices: string | null, answer: string | null) {
  const r = await db.query<{ v: string | null }>(`select private.normalize_for_question($1::jsonb, $2) as v`, [
    choices,
    answer,
  ]);
  return r.rows[0].v;
}

async function insertQ(choices: string | null, answer: string, tier = 1, pool = "ranked") {
  const r = await db.query<{ id: string; answer: string; subtopic: string | null }>(
    `insert into questions (tier, topic, prompt, answer, pool, choices, subtopic)
     values ($1, 'Geometry', 'db mc ' || gen_random_uuid(), $2, $3, $4::jsonb, 'Angles') returning id, answer, subtopic`,
    [tier, answer, pool, choices],
  );
  return r.rows[0];
}

describe("normalize_for_question", () => {
  test("free-text passes through normalize_answer", async () => {
    for (const a of ["6/8", "03", "6/2", " 3/4 ", "-3/-4", "0.5", "abc", null]) {
      const expected = (await db.query<{ v: string | null }>(`select public.normalize_answer($1) as v`, [a])).rows[0].v;
      expect(await norm(null, a), String(a)).toBe(expected);
    }
  });

  test("MC accepts exact in-range indexes only", async () => {
    for (const a of ["1", "2", "3", "4"]) expect(await norm(FOUR, a)).toBe(a);
    expect(await norm(FIVE, "5")).toBe("5");
    const bad = ["5", "6", "0", "03", " 3", "3 ", "3.0", "6/2", "+3", "-1", "", "3\n", "٣", "３", "12"];
    for (const a of bad) expect(await norm(FOUR, a), JSON.stringify(a)).toBeNull();
    expect(await norm(FIVE, "6")).toBeNull();
    expect(await norm(FOUR, null)).toBeNull();
  });

  test("non-array choices never error, just null", async () => {
    expect(await norm(JSON.stringify({ a: 1 }), "1")).toBeNull();
    expect(await norm(JSON.stringify("abcd"), "1")).toBeNull();
    expect(await norm("null", "1")).toBeNull();
  });
});

describe("questions table", () => {
  test("seeded rows keep choices and subtopic null", async () => {
    const r = await db.query<{ n: number; total: number }>(
      `select count(*) filter (where choices is not null or subtopic is not null)::int as n, count(*)::int as total
         from questions`,
    );
    expect(r.rows[0].total).toBeGreaterThan(0);
    expect(r.rows[0].n).toBe(0);
  });

  test("check constraint: 4 or 5 element arrays only", async () => {
    expect((await insertQ(FOUR, "2")).answer).toBe("2");
    expect((await insertQ(FIVE, "5")).subtopic).toBe("Angles");
    // 3 or 6 options get past the answer trigger and hit the check constraint.
    for (const c of [JSON.stringify(["a", "b", "c"]), JSON.stringify([1, 2, 3, 4, 5, 6])]) {
      await expect(insertQ(c, "1"), c).rejects.toThrow(/questions_choices_shape/);
    }
    // Empty arrays and non-arrays are rejected too (by the trigger, which runs first).
    for (const c of ["[]", '{"a":1,"b":2,"c":3,"d":4}', '"abcd"', "null"]) {
      await expect(insertQ(c, "1"), c).rejects.toThrow();
    }
  });

  test("stored MC answers are validated as indexes", async () => {
    for (const a of ["5", "0", "03", "2.0", " 2"]) {
      await expect(insertQ(FOUR, a), a).rejects.toThrow(/invalid_answer_format/);
    }
    await expect(insertQ(null, "0.5")).rejects.toThrow(
      "invalid_answer_format: answers must be integers or fractions like 3/4",
    );
    expect((await insertQ(null, "10/4")).answer).toBe("5/2");
  });

  test("switching a question to MC re-validates its answer", async () => {
    const q = await insertQ(null, "7");
    await expect(db.query(`update questions set choices = $2::jsonb where id = $1`, [q.id, FOUR])).rejects.toThrow(
      /invalid_answer_format/,
    );
    await db.query(`update questions set choices = $2::jsonb, answer = '4' where id = $1`, [q.id, FOUR]);
    const r = await db.query<{ answer: string }>(`select answer from questions where id = $1`, [q.id]);
    expect(r.rows[0].answer).toBe("4");
  });
});

describe("submit_answer", () => {
  test("MC slot by index, free-text slot by math normalization", async () => {
    const a = await makeUser(db, "mcalice");
    const b = await makeUser(db, "mcbob");
    expect(await rpc(db, a, "join_queue")).toBeNull();
    const mid = await rpc<string>(db, b, "join_queue");
    await startedAgo(db, mid, 60);

    const slotQ = async (slot: string) =>
      (
        await db.query<{ id: string }>(`select question_id as id from match_questions where match_id = $1 and slot = $2`, [
          mid,
          slot,
        ])
      ).rows[0].id;
    await db.query(`update questions set choices = $2::jsonb, answer = '2' where id = $1`, [await slotQ("A"), FIVE]);
    await db.query(`update questions set answer = '3' where id = $1`, [await slotQ("B")]);

    const submit = (uid: string, slot: string, ans: string) => rpc<Result>(db, uid, "submit_answer", [mid, slot, ans]);

    for (const bad of ["6", "0", "02", "4/2", "2 ", ""]) {
      expect(await submit(a, "A", bad), bad).toEqual({ status: "invalid_format" });
    }
    expect(await submit(a, "A", "2")).toEqual({ status: "ok", correct: true });
    expect(await submit(b, "A", "5")).toEqual({ status: "ok", correct: false });

    expect(await submit(a, "B", "6/2")).toEqual({ status: "ok", correct: true });
    expect(await submit(b, "B", "03")).toEqual({ status: "ok", correct: true });
  });
});

describe("submit_practice_answer", () => {
  test("MC practice question", async () => {
    await insertQ(FOUR, "1", 3, "practice");
    const c = await makeUser(db, "mccarol");
    await rpc(db, c, "next_practice_question", [3, null, null]);
    for (const bad of ["5", "01", "1.0", " 1"]) {
      expect((await rpc<Result>(db, c, "submit_practice_answer", [bad])).status, bad).toBe("invalid_format");
    }
    const r = await rpc<Result>(db, c, "submit_practice_answer", ["1"]);
    expect(r).toMatchObject({ status: "ok", correct: true, answer: "1" });
  });

  test("free-text practice question", async () => {
    await insertQ(null, "3", 4, "practice");
    const d = await makeUser(db, "mcdave");
    await rpc(db, d, "next_practice_question", [4, null, null]);
    expect((await rpc<Result>(db, d, "submit_practice_answer", ["0.5"])).status).toBe("invalid_format");
    const r = await rpc<Result>(db, d, "submit_practice_answer", ["03"]);
    expect(r).toMatchObject({ status: "ok", correct: true, answer: "3" });
  });

  test("no question served → no_question", async () => {
    const e = await makeUser(db, "mceve");
    expect((await rpc<Result>(db, e, "submit_practice_answer", ["1"])).status).toBe("no_question");
  });
});
