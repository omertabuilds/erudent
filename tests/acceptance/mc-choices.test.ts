import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { answerKeysIn, createDb, makeUser, rpc, seedQuestions, startedAgo, type Db } from "../db/harness";

// Multiple-choice options are returned by get_match and next_practice_question, in stored order,
// without the answer index or the solution until the answer is in / the match is over.

let db: Db;

beforeEach(async () => {
  db = await createDb();
  await seedQuestions(db); // ranked, free-text
}, 180_000);

const FOUR = ["Aspirin", "Ibuprofen", "Paracetamol", "Naproxen"];
const FIVE = ["Liver", "Kidney", "Spleen", "Pancreas", "Heart"];
const LEAKY = ["answer", "answers", "solution", "explanation", "correct", "is_correct", "question_id"];

type Q = Record<string, unknown> & { slot: string };
type Match = { status: string; questions: Q[] | null; opponent: unknown };

async function liveMatch() {
  const a = await makeUser(db, "alice");
  const b = await makeUser(db, "bob");
  expect(await rpc(db, a, "join_queue")).toBeNull();
  const mid = await rpc<string>(db, b, "join_queue");
  expect(mid).toBeTruthy();
  await startedAgo(db, mid, 60);
  const qa = (
    await db.query<{ id: string }>(`select question_id as id from match_questions where match_id = $1 and slot = 'A'`, [mid])
  ).rows[0].id;
  await db.query(`update questions set choices = $2::jsonb, answer = '3' where id = $1`, [qa, JSON.stringify(FOUR)]);
  return { a, b, mid };
}

const bySlot = (m: Match, slot: string) => m.questions!.find((q) => q.slot === slot)!;

describe("get_match", () => {
  test("MC slots carry their choices in stored order; free-text slots are unchanged; nothing reveals the answer", async () => {
    const { a, b, mid } = await liveMatch();
    for (const uid of [a, b]) {
      const m = await rpc<Match>(db, uid, "get_match", [mid]);
      expect(m.status).toBe("active");
      expect(bySlot(m, "A").choices).toEqual(FOUR);
      expect(Object.keys(bySlot(m, "A")).sort()).toEqual(["choices", "points", "prompt", "slot", "tier", "topic"]);
      for (const s of ["B", "C"]) {
        expect(Object.keys(bySlot(m, s)).sort()).toEqual(["points", "prompt", "slot", "tier", "topic"]);
      }
      expect(m.questions!.map((q) => q.slot)).toEqual(["A", "B", "C"]);
      for (const q of m.questions!) for (const k of LEAKY) expect(q, `${q.slot}.${k}`).not.toHaveProperty(k);
      expect(answerKeysIn(m.opponent)).toEqual([]);
    }
  });

  test("after answering, the questions still don't reveal the index until the match ends; then answer and choices are both there", async () => {
    const { a, b, mid } = await liveMatch();
    expect(await rpc(db, a, "submit_answer", [mid, "A", "2"])).toEqual({ status: "ok", correct: false });
    const during = await rpc<Match>(db, b, "get_match", [mid]);
    expect(answerKeysIn(during.questions)).toEqual([]);
    expect(bySlot(during, "A").choices).toEqual(FOUR);

    await startedAgo(db, mid, 400);
    const done = await rpc<Match>(db, a, "finish_match", [mid]);
    expect(done.status).toBe("finished");
    expect(bySlot(done, "A").answer).toBe("3");
    expect(bySlot(done, "A").choices).toEqual(FOUR);
    expect(bySlot(done, "B")).not.toHaveProperty("choices");
  });

  test("before the start the questions list is still empty", async () => {
    const a = await makeUser(db, "alice");
    const b = await makeUser(db, "bob");
    await rpc(db, a, "join_queue");
    const mid = await rpc<string>(db, b, "join_queue");
    const m = await rpc<Match>(db, a, "get_match", [mid]);
    expect(m.questions).toEqual([]);
  });
});

describe("next_practice_question", () => {
  const BASE_KEYS = ["auto", "max_tier", "min_tier", "progress", "prompt", "question_id", "selected_tier", "tier", "topic"];

  test("an MC practice question carries its choices in order and never the answer", async () => {
    await db.query(
      `insert into questions (tier, topic, prompt, answer, pool, choices) values (1, 'Anatomy', 'Largest organ?', '5', 'practice', $1::jsonb)`,
      [JSON.stringify(FIVE)],
    );
    const c = await makeUser(db, "carol");
    const first = await rpc<Record<string, unknown>>(db, c, "next_practice_question", [1, null, null]);
    expect(first.choices).toEqual(FIVE);
    expect(Object.keys(first).sort()).toEqual([...BASE_KEYS, "choices"].sort());
    expect(answerKeysIn(first)).toEqual([]);
    const again = await rpc<Record<string, unknown>>(db, c, "next_practice_question", [1, null, null]);
    expect(again.question_id).toBe(first.question_id);
    expect(again.choices).toEqual(FIVE);
  });

  test("a free-text practice question is unchanged (no choices key)", async () => {
    await db.query(`insert into questions (tier, topic, prompt, answer, pool) values (2, 'Algebra', '1+2?', '3', 'practice')`);
    const d = await makeUser(db, "dave");
    const r = await rpc<Record<string, unknown>>(db, d, "next_practice_question", [2, null, null]);
    expect(Object.keys(r).sort()).toEqual(BASE_KEYS);
    expect(answerKeysIn(r)).toEqual([]);
  });

  test("an empty pool still raises no_questions_for_tier", async () => {
    const e = await makeUser(db, "carl");
    await expect(rpc(db, e, "next_practice_question", [3, null, null])).rejects.toThrow(/no_questions_for_tier/);
  });
});

describe("grants", () => {
  test("signatures and grants are unchanged", async () => {
    const r = await db.query<Record<string, boolean>>(
      `select has_function_privilege('anon', 'public.next_practice_question(int,int,int)', 'execute') as np_anon,
              has_function_privilege('authenticated', 'public.next_practice_question(int,int,int)', 'execute') as np_auth,
              has_function_privilege('anon', 'public.get_match(uuid)', 'execute') as gm_anon,
              has_function_privilege('authenticated', 'public.get_match(uuid)', 'execute') as gm_auth,
              has_function_privilege('service_role', 'public.get_match(uuid)', 'execute') as gm_service`,
    );
    expect(r.rows[0]).toEqual({ np_anon: false, np_auth: true, gm_anon: false, gm_auth: true, gm_service: true });
  });
});

describe("db tests", () => {
  test("tests/db/mc_choices.test.ts exists and covers both functions", () => {
    const file = join(__dirname, "../db/mc_choices.test.ts");
    expect(existsSync(file)).toBe(true);
    const src = readFileSync(file, "utf8");
    expect(src).toMatch(/get_match/);
    expect(src).toMatch(/next_practice_question/);
    expect(src).toMatch(/choices/);
  });
});
