import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { answerFor, asUser, createDb, makeUser, rpc, seedQuestions, startedAgo, type Db } from "../db/harness";

// Server-side anti-cheat: tab strikes 1-2 warn, strike 3 forfeits the match (Elo moves, 'tab_forfeit' flag).
// report_paste locks a slot as incorrect with a 'paste' flag; submit_answer then says already_answered.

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

const profile = async (uid: string) =>
  (await db.query<{ elo: number; matches_played: number }>(`select elo, matches_played from profiles where id = $1`, [uid])).rows[0];

const wrong = async (mid: string, slot: string) => String(Number(await answerFor(db, mid, slot)) + 1);

describe("focus_event", () => {
  test("strikes 1 and 2 warn with the count and cost nothing", async () => {
    const { a, mid } = await rankedMatch();
    await startedAgo(db, mid, 30);
    expect(await rpc(db, a, "focus_event", [mid, "B"])).toEqual({ status: "warning", strikes: 1 });
    expect(await rpc(db, a, "focus_event", [mid, "B"])).toEqual({ status: "warning", strikes: 2 });
    expect(await subs(mid, a)).toEqual([]);
    expect(await cheatFlags(a)).toEqual([]);
    expect((await matchRow(mid)).status).toBe("active");
  });

  test("strike 3 forfeits the match, moves Elo and records one tab_forfeit flag; later events are ignored", async () => {
    const { a, b, mid } = await rankedMatch();
    await startedAgo(db, mid, 30);
    await rpc(db, a, "focus_event", [mid, "B"]);
    await rpc(db, a, "focus_event", [mid, "B"]);
    expect(await rpc(db, a, "focus_event", [mid, "B"])).toEqual({ status: "forfeited", strikes: 3 });

    expect(await matchRow(mid)).toEqual({ status: "finished", forfeited_by: a });
    const results = await db.query<{ user_id: string; result: string }>(
      `select user_id, result from match_players where match_id = $1`,
      [mid],
    );
    expect(Object.fromEntries(results.rows.map((r) => [r.user_id, r.result]))).toEqual({ [a]: "loss", [b]: "win" });
    const pa = await profile(a);
    const pb = await profile(b);
    expect(pa.elo).toBeLessThan(900);
    expect(pb.elo).toBeGreaterThan(900);
    expect(pa.matches_played).toBe(1);
    expect(pb.matches_played).toBe(1);
    expect(await cheatFlags(a)).toEqual([{ kind: "tab_forfeit", match_id: mid, slot: "B" }]);

    expect(await rpc(db, a, "focus_event", [mid, "B"])).toEqual({ status: "ignored" });
    expect(await cheatFlags(a)).toHaveLength(1);
    expect((await profile(a)).elo).toBe(pa.elo);
    expect((await profile(a)).matches_played).toBe(1);
  });

  test("a tab forfeit counts toward bans", async () => {
    const { a, mid } = await rankedMatch();
    await startedAgo(db, mid, 30);
    for (let i = 0; i < 2; i++) await db.query(`select private.add_cheat_flag($1::uuid, null, null, 'paste')`, [a]);
    for (let i = 0; i < 3; i++) await rpc(db, a, "focus_event", [mid, "A"]);
    const ban = await db.query<{ flag_count: number | null }>(
      `select (private.active_ban($1::uuid)).flag_count as flag_count`,
      [a],
    );
    expect(ban.rows[0].flag_count).toBe(3);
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
  test("locks the slot as incorrect, flags once, and a locked answer can't be resubmitted", async () => {
    const { a, mid } = await rankedMatch();
    await startedAgo(db, mid, 30);
    expect(await rpc(db, a, "report_paste", [mid, "B"])).toMatchObject({ status: "locked" });
    expect(await subs(mid, a)).toEqual([{ slot: "B", answer: null, correct: false }]);
    expect(await cheatFlags(a)).toEqual([{ kind: "paste", match_id: mid, slot: "B" }]);

    const res = await rpc<{ status: string }>(db, a, "submit_answer", [mid, "B", await answerFor(db, mid, "B")]);
    expect(res.status).toBe("already_answered");
    expect(await subs(mid, a)).toEqual([{ slot: "B", answer: null, correct: false }]);

    expect(await rpc(db, a, "report_paste", [mid, "B"])).toMatchObject({ status: "already_answered" });
    expect(await cheatFlags(a)).toHaveLength(1);
    expect((await matchRow(mid)).status).toBe("active");
  });

  test("a paste on an already answered slot changes nothing", async () => {
    const { a, mid } = await rankedMatch();
    await startedAgo(db, mid, 60);
    const right = await answerFor(db, mid, "A");
    await rpc(db, a, "submit_answer", [mid, "A", right]);
    expect(await rpc(db, a, "report_paste", [mid, "A"])).toMatchObject({ status: "already_answered" });
    expect(await subs(mid, a)).toEqual([{ slot: "A", answer: right, correct: true }]);
    expect(await cheatFlags(a)).toEqual([]);
  });

  test("a paste on the last open slot finishes the match", async () => {
    const { a, b, mid } = await rankedMatch();
    await startedAgo(db, mid, 120);
    await rpc(db, a, "submit_answer", [mid, "A", await answerFor(db, mid, "A")]);
    await rpc(db, a, "submit_answer", [mid, "C", await answerFor(db, mid, "C")]);
    for (const slot of ["A", "B", "C"]) await rpc(db, b, "submit_answer", [mid, slot, await wrong(mid, slot)]);
    expect((await matchRow(mid)).status).toBe("active");

    await rpc(db, a, "report_paste", [mid, "B"]);
    expect((await matchRow(mid)).status).toBe("finished");
    const me = await db.query<{ score: number; result: string }>(
      `select score, result from match_players where match_id = $1 and user_id = $2`,
      [mid, a],
    );
    expect(me.rows[0]).toEqual({ score: 4, result: "win" });
  });

  test("ignored before the start, in friend matches and after the match is over", async () => {
    const r = await rankedMatch();
    expect(await rpc(db, r.a, "report_paste", [r.mid, "A"])).toMatchObject({ status: "ignored" });
    expect(await subs(r.mid, r.a)).toEqual([]);

    await db.query(`update matches set status = 'finished', finished_at = now() where id = $1`, [r.mid]);
    await startedAgo(db, r.mid, 30);
    expect(await rpc(db, r.a, "report_paste", [r.mid, "A"])).toMatchObject({ status: "ignored" });
    expect(await subs(r.mid, r.a)).toEqual([]);
    expect(await cheatFlags(r.a)).toEqual([]);
  });

  test("ignored in friend matches", async () => {
    const { a, mid } = await friendMatch();
    await startedAgo(db, mid, 30);
    expect(await rpc(db, a, "report_paste", [mid, "A"])).toMatchObject({ status: "ignored" });
    expect(await subs(mid, a)).toEqual([]);
    expect(await cheatFlags(a)).toEqual([]);
  });

  test("outsiders and bad slots are rejected", async () => {
    const { a, mid } = await rankedMatch();
    await startedAgo(db, mid, 30);
    const eve = await makeUser(db, "eve");
    await expect(rpc(db, eve, "report_paste", [mid, "A"])).rejects.toThrow(/not_participant/);
    await expect(rpc(db, a, "report_paste", [mid, "D"])).rejects.toThrow(/invalid_slot/);
    expect(await cheatFlags(eve)).toEqual([]);
    expect(await cheatFlags(a)).toEqual([]);
  });

  test("security definer, pinned search_path, signed-in only", async () => {
    const fns = await db.query<{ proname: string; prosecdef: boolean; proconfig: string[] | null; anon: boolean; authd: boolean }>(
      `select p.proname, p.prosecdef, p.proconfig,
              has_function_privilege('anon', p.oid, 'execute') as anon,
              has_function_privilege('authenticated', p.oid, 'execute') as authd
         from pg_proc p where p.pronamespace = 'public'::regnamespace
          and p.proname in ('focus_event', 'report_paste') order by p.proname`,
    );
    expect(fns.rows.map((f) => f.proname)).toEqual(["focus_event", "report_paste"]);
    for (const f of fns.rows) {
      expect(f.prosecdef).toBe(true);
      expect((f.proconfig ?? []).some((c) => /^search_path=public, private, pg_temp$/.test(c))).toBe(true);
      expect(f.anon).toBe(false);
      expect(f.authd).toBe(true);
    }
    await expect(asUser(db, null, `select public.report_paste(gen_random_uuid(), 'A')`)).rejects.toThrow(/permission denied/);
  });
});

describe("server checks without client events", () => {
  test("too_fast and time limits still apply when the client never reports anything", async () => {
    const { a, mid } = await rankedMatch();
    await startedAgo(db, mid, 5);
    await rpc(db, a, "submit_answer", [mid, "C", await answerFor(db, mid, "C")]);
    const flags = await db.query<{ reason: string }>(`select reason from flags where user_id = $1`, [a]);
    expect(flags.rows.map((r) => r.reason).some((r) => /^too_fast:C:/.test(r))).toBe(true);

    await startedAgo(db, mid, 400);
    const late = await rpc<{ status: string }>(db, a, "submit_answer", [mid, "A", await answerFor(db, mid, "A")]);
    expect(late.status).toBe("time_up");
    expect((await matchRow(mid)).status).toBe("finished");
    expect(await cheatFlags(a)).toEqual([]);
    expect(await rpc(db, a, "my_ban")).toBeNull();
  });
});

describe("db tests", () => {
  test("tests/db/anticheat.test.ts exists and covers the new rules", () => {
    const file = join(__dirname, "../db/anticheat.test.ts");
    expect(existsSync(file)).toBe(true);
    const src = readFileSync(file, "utf8");
    expect(src).toMatch(/report_paste/);
    expect(src).toMatch(/focus_event/);
    expect(src).toMatch(/tab_forfeit/);
  });
});
