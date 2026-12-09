import { beforeEach, describe, expect, test } from "vitest";
import { answerFor, createDb, makeUser, rpc, seedQuestions, startedAgo, type Db } from "./harness";

// Server-side anti-cheat: focus_event strikes 1-2 warn, strike 3 forfeits the match with a
// 'tab_forfeit' flag. report_paste locks a slot as incorrect with a 'paste' flag.

let db: Db;

beforeEach(async () => {
  db = await createDb();
  await seedQuestions(db);
}, 180_000);

async function rankedMatch() {
  const a = await makeUser(db, "alice");
  const b = await makeUser(db, "bob");
  expect(await rpc(db, a, "join_queue")).toBeNull();
  const mid = await rpc<string>(db, b, "join_queue");
  expect(mid).toBeTruthy();
  return { a, b, mid };
}

async function friendMatch() {
  const a = await makeUser(db, "alice");
  const b = await makeUser(db, "bob");
  const { match_id, code } = await rpc<{ match_id: string; code: string }>(db, a, "create_friend_match");
  await rpc(db, b, "join_friend_match", [code]);
  return { a, b, mid: match_id };
}

const cheatFlags = async (uid: string) =>
  (await db.query<{ kind: string; match_id: string | null; slot: string | null }>(
    `select kind, match_id, slot from cheat_flags where user_id = $1 order by id`,
    [uid],
  )).rows;

const subs = async (mid: string, uid: string) =>
  (await db.query<{ slot: string; answer: string | null; correct: boolean }>(
    `select slot, answer, correct from submissions where match_id = $1 and user_id = $2 order by slot`,
    [mid, uid],
  )).rows;

const matchRow = async (mid: string) =>
  (await db.query<{ status: string; forfeited_by: string | null }>(
    `select status, forfeited_by from matches where id = $1`,
    [mid],
  )).rows[0];

const elo = async (uid: string) =>
  (await db.query<{ elo: number }>(`select elo from profiles where id = $1`, [uid])).rows[0].elo;

const wrong = async (mid: string, slot: string) => String(Number(await answerFor(db, mid, slot)) + 1);

describe("focus_event", () => {
  test("strikes 1 and 2 warn with no penalty", async () => {
    const { a, mid } = await rankedMatch();
    await startedAgo(db, mid, 30);
    expect(await rpc(db, a, "focus_event", [mid, "A"])).toEqual({ status: "warning", strikes: 1 });
    expect(await rpc(db, a, "focus_event", [mid, "A"])).toEqual({ status: "warning", strikes: 2 });
    expect(await subs(mid, a)).toEqual([]);
    expect(await cheatFlags(a)).toEqual([]);
    expect((await matchRow(mid)).status).toBe("active");
  });

  test("strike 3 forfeits the match with one tab_forfeit flag; a 4th event is ignored", async () => {
    const { a, b, mid } = await rankedMatch();
    await startedAgo(db, mid, 30);
    await rpc(db, a, "focus_event", [mid, "C"]);
    await rpc(db, a, "focus_event", [mid, "C"]);
    expect(await rpc(db, a, "focus_event", [mid, "C"])).toEqual({ status: "forfeited", strikes: 3 });
    expect(await matchRow(mid)).toEqual({ status: "finished", forfeited_by: a });
    const ea = await elo(a);
    expect(ea).toBeLessThan(900);
    expect(await elo(b)).toBeGreaterThan(900);
    expect(await cheatFlags(a)).toEqual([{ kind: "tab_forfeit", match_id: mid, slot: "C" }]);

    expect(await rpc(db, a, "focus_event", [mid, "C"])).toEqual({ status: "ignored" });
    expect(await cheatFlags(a)).toHaveLength(1);
    expect(await elo(a)).toBe(ea);
  });

  test("a bad slot on strike 3 still forfeits, with a null flag slot", async () => {
    const { a, mid } = await rankedMatch();
    await startedAgo(db, mid, 30);
    for (let i = 0; i < 3; i++) await rpc(db, a, "focus_event", [mid, "Z"]);
    expect(await cheatFlags(a)).toEqual([{ kind: "tab_forfeit", match_id: mid, slot: null }]);
    expect((await matchRow(mid)).status).toBe("finished");
  });

  test("friend matches ignore focus events", async () => {
    const { a, mid } = await friendMatch();
    await startedAgo(db, mid, 30);
    for (let i = 0; i < 3; i++) expect(await rpc(db, a, "focus_event", [mid, "A"])).toEqual({ status: "ignored" });
    expect((await matchRow(mid)).status).toBe("active");
    expect(await cheatFlags(a)).toEqual([]);
  });
});

describe("report_paste", () => {
  test("locks the slot as incorrect with one paste flag; submit_answer then says already_answered", async () => {
    const { a, mid } = await rankedMatch();
    await startedAgo(db, mid, 30);
    expect(await rpc(db, a, "report_paste", [mid, "B"])).toEqual({ status: "locked", slot: "B" });
    expect(await subs(mid, a)).toEqual([{ slot: "B", answer: null, correct: false }]);
    expect(await cheatFlags(a)).toEqual([{ kind: "paste", match_id: mid, slot: "B" }]);
    const res = await rpc<{ status: string }>(db, a, "submit_answer", [mid, "B", await answerFor(db, mid, "B")]);
    expect(res.status).toBe("already_answered");
  });

  test("a repeat paste adds no second flag", async () => {
    const { a, mid } = await rankedMatch();
    await startedAgo(db, mid, 30);
    await rpc(db, a, "report_paste", [mid, "A"]);
    expect(await rpc(db, a, "report_paste", [mid, "A"])).toEqual({ status: "already_answered" });
    expect(await cheatFlags(a)).toHaveLength(1);
  });

  test("a paste on the last open slot finishes the match", async () => {
    const { a, b, mid } = await rankedMatch();
    await startedAgo(db, mid, 120);
    await rpc(db, a, "submit_answer", [mid, "A", await answerFor(db, mid, "A")]);
    await rpc(db, a, "submit_answer", [mid, "B", await answerFor(db, mid, "B")]);
    for (const slot of ["A", "B", "C"]) await rpc(db, b, "submit_answer", [mid, slot, await wrong(mid, slot)]);
    expect((await matchRow(mid)).status).toBe("active");
    await rpc(db, a, "report_paste", [mid, "C"]);
    expect((await matchRow(mid)).status).toBe("finished");
  });

  test("ignored before the start and in a finished match", async () => {
    const r = await rankedMatch();
    expect(await rpc(db, r.a, "report_paste", [r.mid, "A"])).toEqual({ status: "ignored" });

    await startedAgo(db, r.mid, 30);
    await db.query(`update matches set status = 'finished', finished_at = now() where id = $1`, [r.mid]);
    expect(await rpc(db, r.a, "report_paste", [r.mid, "A"])).toEqual({ status: "ignored" });
    expect(await subs(r.mid, r.a)).toEqual([]);
    expect(await cheatFlags(r.a)).toEqual([]);
  });

  test("ignored in a friend match", async () => {
    const f = await friendMatch();
    await startedAgo(db, f.mid, 30);
    expect(await rpc(db, f.a, "report_paste", [f.mid, "A"])).toEqual({ status: "ignored" });
    expect(await cheatFlags(f.a)).toEqual([]);
  });

  test("outsiders get not_participant and a bad slot gets invalid_slot", async () => {
    const { a, mid } = await rankedMatch();
    await startedAgo(db, mid, 30);
    const eve = await makeUser(db, "eve");
    await expect(rpc(db, eve, "report_paste", [mid, "A"])).rejects.toThrow(/not_participant/);
    await expect(rpc(db, a, "report_paste", [mid, "D"])).rejects.toThrow(/invalid_slot/);
    expect(await cheatFlags(a)).toEqual([]);
  });
});

describe("server-only checks", () => {
  test("a fast correct C gets a too_fast flag", async () => {
    const { a, mid } = await rankedMatch();
    await startedAgo(db, mid, 5);
    await rpc(db, a, "submit_answer", [mid, "C", await answerFor(db, mid, "C")]);
    const flags = await db.query<{ reason: string }>(`select reason from flags where user_id = $1`, [a]);
    expect(flags.rows.some((r) => /^too_fast:C:/.test(r.reason))).toBe(true);
  });

  test("a submit after ends_at returns time_up and finishes the match", async () => {
    const { a, mid } = await rankedMatch();
    await startedAgo(db, mid, 60);
    await rpc(db, a, "submit_answer", [mid, "B", await answerFor(db, mid, "B")]);
    await startedAgo(db, mid, 400);
    const res = await rpc<{ status: string }>(db, a, "submit_answer", [mid, "A", await answerFor(db, mid, "A")]);
    expect(res.status).toBe("time_up");
    expect((await matchRow(mid)).status).toBe("finished");
  });
});
