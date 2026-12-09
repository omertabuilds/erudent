import { beforeAll, describe, expect, test } from "vitest";
import { answerFor, createDb, makeUser, rpc, seedQuestions, startedAgo, type Db } from "../db/harness";

// Multiple-choice questions: questions.choices (4 or 5 options) + subtopic; MC answers are strict 1-based indexes.

let db: Db;

// PGlite setup can exceed 60 s on a busy machine.
beforeAll(async () => {
  db = await createDb();
  await seedQuestions(db); // ranked, free-text
}, 180_000);

const FOUR = JSON.stringify(["a", "b", "c", "d"]);
const FIVE = JSON.stringify(["a", "b", "c", "d", "e"]);

async function insertQ(choices: string | null, answer: string, tier = 1, pool = "ranked") {
  const r = await db.query<{ id: string; answer: string }>(
    `insert into questions (tier, topic, prompt, answer, pool, choices, subtopic)
     values ($1, 'Algebra', 'mc prompt ' || gen_random_uuid(), $2, $3, $4::jsonb, 'Linear') returning id, answer`,
    [tier, answer, pool, choices],
  );
  return r.rows[0];
}

async function norm(choices: string | null, answer: string | null) {
  const r = await db.query<{ v: string | null }>(`select private.normalize_for_question($1::jsonb, $2) as v`, [
    choices,
    answer,
  ]);
  return r.rows[0].v;
}

describe("schema", () => {
  test("questions has nullable choices (jsonb) and subtopic (text); existing rows untouched", async () => {
    const cols = await db.query<{ column_name: string; data_type: string; is_nullable: string }>(
      `select column_name, data_type, is_nullable from information_schema.columns
        where table_schema = 'public' and table_name = 'questions' and column_name in ('choices', 'subtopic')
        order by column_name`,
    );
    expect(cols.rows).toEqual([
      { column_name: "choices", data_type: "jsonb", is_nullable: "YES" },
      { column_name: "subtopic", data_type: "text", is_nullable: "YES" },
    ]);
    const seeded = await db.query<{ n: number }>(
      `select count(*)::int as n from questions where choices is not null or subtopic is not null`,
    );
    expect(seeded.rows[0].n).toBe(0);
  });

  test("4 or 5 options are accepted, MC answer stored as the index", async () => {
    expect((await insertQ(FOUR, "4")).answer).toBe("4");
    expect((await insertQ(FIVE, "5")).answer).toBe("5");
    expect((await insertQ(null, "6/8")).answer).toBe("3/4"); // free-text unchanged
  });

  test("choices must be a jsonb array of 4 or 5 elements", async () => {
    const bad = [
      JSON.stringify(["a", "b", "c"]),
      JSON.stringify(["a", "b", "c", "d", "e", "f"]),
      "[]",
      JSON.stringify({ a: 1, b: 2, c: 3, d: 4 }),
      JSON.stringify("abcd"),
      "null",
    ];
    for (const choices of bad) {
      await expect(insertQ(choices, "1"), choices).rejects.toThrow();
    }
    const ok = await insertQ(FOUR, "1");
    expect(ok.answer).toBe("1");
  });

  test("stored MC answers must be a valid 1-based index", async () => {
    await insertQ(FOUR, "2"); // valid first, so the rejections below are about the answer
    for (const answer of ["5", "0", "03", "-1", "6/2", "3.0", ""]) {
      await expect(insertQ(FOUR, answer), answer).rejects.toThrow(/invalid_answer_format/);
    }
    await expect(insertQ(FIVE, "6")).rejects.toThrow(/invalid_answer_format/);
  });
});

describe("normalize_for_question", () => {
  test("null choices: same as normalize_answer", async () => {
    expect(await norm(null, "6/8")).toBe("3/4");
    expect(await norm(null, "6/2")).toBe("3");
    expect(await norm(null, "03")).toBe("3");
    expect(await norm(null, "0.5")).toBeNull();
  });

  test("MC: only exact ASCII 1..n", async () => {
    expect(await norm(FOUR, "1")).toBe("1");
    expect(await norm(FOUR, "4")).toBe("4");
    expect(await norm(FIVE, "5")).toBe("5");
    for (const a of ["5", "0", "6", "-1", "03", " 3", "3 ", "3.0", "6/2", "+3", "", "3\n", "٣", "３"]) {
      expect(await norm(FOUR, a), JSON.stringify(a)).toBeNull();
    }
    expect(await norm(FIVE, "6")).toBeNull();
    expect(await norm(FOUR, null)).toBeNull();
  });
});

describe("submit_answer (duels)", () => {
  test("MC slot graded by index; free-text slot unchanged", async () => {
    const a = await makeUser(db, "alice");
    const b = await makeUser(db, "bob");
    expect(await rpc(db, a, "join_queue")).toBeNull();
    const mid = await rpc<string>(db, b, "join_queue");
    expect(mid).toBeTruthy();
    await startedAgo(db, mid, 60);

    const qid = async (slot: string) =>
      (await db.query<{ id: string }>(`select question_id as id from match_questions where match_id = $1 and slot = $2`, [mid, slot]))
        .rows[0].id;
    await db.query(`update questions set choices = $2::jsonb, answer = '3' where id = $1`, [await qid("A"), FOUR]);
    await db.query(`update questions set answer = '3' where id = $1`, [await qid("B")]);
    expect(await answerFor(db, mid, "A")).toBe("3");

    type Res = { status: string; correct?: boolean };
    const submit = (uid: string, slot: string, ans: string) => rpc<Res>(db, uid, "submit_answer", [mid, slot, ans]);

    // MC: malformed or out-of-range indexes don't use up the attempt
    for (const bad of ["03", "6/2", "5", "0", " 3"]) {
      expect(await submit(a, "A", bad), bad).toEqual({ status: "invalid_format" });
    }
    expect(await submit(a, "A", "3")).toEqual({ status: "ok", correct: true });
    expect(await submit(b, "A", "2")).toEqual({ status: "ok", correct: false });

    // Free-text: math normalization as before
    expect(await submit(a, "B", "0.5")).toEqual({ status: "invalid_format" });
    expect(await submit(a, "B", "6/2")).toEqual({ status: "ok", correct: true });
    expect(await submit(b, "B", "03")).toEqual({ status: "ok", correct: true });

    const subs = await db.query<{ slot: string; answer: string; correct: boolean }>(
      `select slot, answer, correct from submissions where match_id = $1 and user_id = $2 order by slot`,
      [mid, a],
    );
    expect(subs.rows).toEqual([
      { slot: "A", answer: "3", correct: true },
      { slot: "B", answer: "3", correct: true },
    ]);
  });
});

describe("submit_practice_answer", () => {
  type Res = { status: string; correct?: boolean; answer?: string };

  test("MC practice question graded by index", async () => {
    await insertQ(FIVE, "5", 1, "practice"); // the only tier-1 practice question
    const c = await makeUser(db, "carol");
    await rpc(db, c, "next_practice_question", [1, null, null]);
    const submit = (ans: string) => rpc<Res>(db, c, "submit_practice_answer", [ans]);

    for (const bad of ["05", "6", "0", "10/2", ""]) {
      expect((await submit(bad)).status, bad).toBe("invalid_format");
    }
    let r = await submit("4");
    expect(r.status).toBe("ok");
    expect(r.correct).toBe(false);
    expect(r.answer).toBe("5");

    await rpc(db, c, "next_practice_question", [1, null, null]);
    r = await submit("5");
    expect(r.status).toBe("ok");
    expect(r.correct).toBe(true);
  });

  test("free-text practice question unchanged", async () => {
    await insertQ(null, "3", 2, "practice"); // the only tier-2 practice question
    const d = await makeUser(db, "dave");
    await rpc(db, d, "next_practice_question", [2, null, null]);
    expect((await rpc<Res>(db, d, "submit_practice_answer", ["0.5"])).status).toBe("invalid_format");
    const r = await rpc<Res>(db, d, "submit_practice_answer", ["6/2"]);
    expect(r.status).toBe("ok");
    expect(r.correct).toBe(true);
  });
});
