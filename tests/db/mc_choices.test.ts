import { beforeEach, describe, expect, test } from "vitest";
import { answerKeysIn, createDb, makeUser, rpc, seedQuestions, startedAgo, type Db } from "./harness";

// get_match and next_practice_question return MC choices in stored order, never the answer index
// (or anything revealing it) before the answer is in / the match is over.

let db: Db;

// PGlite setup can exceed 60 s on a busy machine.
beforeEach(async () => {
  db = await createDb();
  await seedQuestions(db); // ranked, free-text
}, 180_000);

const FOUR = ["w", "x", "y", "z"];
const FIVE = ["one", "two", "three", "four", "five"];
const LEAKY = ["answer", "answers", "solution", "explanation", "correct", "is_correct", "question_id"];
const OLD_KEYS = ["points", "prompt", "slot", "tier", "topic"];

type Q = Record<string, unknown> & { slot: string };
type Match = { status: string; questions: Q[]; opponent: unknown };

const bySlot = (m: Match, slot: string) => m.questions.find((q) => q.slot === slot)!;

async function makeMC(mid: string, slot: string, choices: string[], answer: string) {
  await db.query(
    `update questions set choices = $3::jsonb, answer = $4
      where id = (select question_id from match_questions where match_id = $1 and slot = $2)`,
    [mid, slot, JSON.stringify(choices), answer],
  );
}

async function pair() {
  const a = await makeUser(db, "alice");
  const b = await makeUser(db, "bob");
  await rpc(db, a, "join_queue");
  const mid = await rpc<string>(db, b, "join_queue");
  return { a, b, mid };
}

describe("get_match", () => {
  test("mixed match: MC choices in stored order for both players and across calls; math slots keep the old keys", async () => {
    const { a, b, mid } = await pair();
    await startedAgo(db, mid, 30);
    await makeMC(mid, "A", FOUR, "2");
    await makeMC(mid, "C", FIVE, "5");
    for (const uid of [a, b, a, b]) {
      const m = await rpc<Match>(db, uid, "get_match", [mid]);
      expect(m.questions.map((q) => q.slot)).toEqual(["A", "B", "C"]);
      expect(bySlot(m, "A").choices).toEqual(FOUR);
      expect(bySlot(m, "C").choices).toEqual(FIVE);
      expect(Object.keys(bySlot(m, "B")).sort()).toEqual(OLD_KEYS);
      for (const q of m.questions) for (const k of LEAKY) expect(q, `${q.slot}.${k}`).not.toHaveProperty(k);
      expect(answerKeysIn(m.opponent)).toEqual([]);
    }
  });

  test("no answer leaks after a submit; after finish answer and choices are both there", async () => {
    const { a, b, mid } = await pair();
    await startedAgo(db, mid, 30);
    await makeMC(mid, "A", FOUR, "3");
    await rpc(db, a, "submit_answer", [mid, "A", "3"]);
    for (const uid of [a, b]) {
      const m = await rpc<Match>(db, uid, "get_match", [mid]);
      for (const q of m.questions) for (const k of LEAKY) expect(q, `${q.slot}.${k}`).not.toHaveProperty(k);
      expect(bySlot(m, "A").choices).toEqual(FOUR);
    }
    await startedAgo(db, mid, 400);
    const done = await rpc<Match>(db, a, "finish_match", [mid]);
    expect(done.status).toBe("finished");
    const after = await rpc<Match>(db, b, "get_match", [mid]);
    expect(bySlot(after, "A").answer).toBe("3");
    expect(bySlot(after, "A").choices).toEqual(FOUR);
    expect(bySlot(after, "B")).not.toHaveProperty("choices");
  });

  test("before the start questions is still []", async () => {
    const { a, mid } = await pair();
    const m = await rpc<Match>(db, a, "get_match", [mid]);
    expect(m.questions).toEqual([]);
  });

  test("a non-participant still gets not_participant", async () => {
    const { mid } = await pair();
    await startedAgo(db, mid, 30);
    const eve = await makeUser(db, "eve");
    await expect(rpc(db, eve, "get_match", [mid])).rejects.toThrow(/not_participant/);
  });
});

describe("next_practice_question", () => {
  const BASE_KEYS = ["auto", "max_tier", "min_tier", "progress", "prompt", "question_id", "selected_tier", "tier", "topic"];

  test("free-text practice is unchanged", async () => {
    await db.query(`insert into questions (tier, topic, prompt, answer, pool) values (2, 'Algebra', '2+2?', '4', 'practice')`);
    const u = await makeUser(db, "dave");
    const r = await rpc<Record<string, unknown>>(db, u, "next_practice_question", [2, null, null]);
    expect(Object.keys(r).sort()).toEqual(BASE_KEYS);
  });

  test("MC practice returns choices in order and no answer keys", async () => {
    await db.query(
      `insert into questions (tier, topic, prompt, answer, solution, pool, choices)
       values (1, 'Algebra', 'pick', '4', 'why', 'practice', $1::jsonb)`,
      [JSON.stringify(FIVE)],
    );
    const u = await makeUser(db, "carol");
    const r = await rpc<Record<string, unknown>>(db, u, "next_practice_question", [1, null, null]);
    expect(r.choices).toEqual(FIVE);
    expect(Object.keys(r).sort()).toEqual([...BASE_KEYS, "choices"].sort());
    for (const k of LEAKY.filter((k) => k !== "question_id")) expect(r).not.toHaveProperty(k);
    expect(answerKeysIn(r)).toEqual([]);
  });

  test("an exhausted pool still raises no_questions_for_tier", async () => {
    const u = await makeUser(db, "carl");
    await expect(rpc(db, u, "next_practice_question", [4, null, null])).rejects.toThrow(/no_questions_for_tier/);
  });
});

describe("grants", () => {
  test("unchanged; the private base is not callable by clients", async () => {
    const r = await db.query<Record<string, boolean>>(
      `select has_function_privilege('anon', 'public.next_practice_question(int,int,int)', 'execute') as np_anon,
              has_function_privilege('authenticated', 'public.next_practice_question(int,int,int)', 'execute') as np_auth,
              has_function_privilege('authenticated', 'private.next_practice_question_base(int,int,int)', 'execute') as base_auth,
              has_function_privilege('anon', 'public.get_match(uuid)', 'execute') as gm_anon,
              has_function_privilege('authenticated', 'public.get_match(uuid)', 'execute') as gm_auth,
              has_function_privilege('service_role', 'public.get_match(uuid)', 'execute') as gm_service`,
    );
    expect(r.rows[0]).toEqual({
      np_anon: false,
      np_auth: true,
      base_auth: false,
      gm_anon: false,
      gm_auth: true,
      gm_service: true,
    });
  });
});
