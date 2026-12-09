import { beforeEach, describe, expect, test } from "vitest";
import { createDb, makeUser, rpc, seedQuestions, type Db } from "./harness";

// create_friend_match: 10 per player per 10 minutes (raises rate_limited past that).
// report_player: 10 new reports per player per hour; a repeat report on the same match is a quiet
// no-op that keeps the first row and uses no quota.

let db: Db;
let a: string;
let b: string;

beforeEach(async () => {
  db = await createDb();
  await seedQuestions(db, 1);
  a = await makeUser(db, "alice");
  b = await makeUser(db, "bob");
}, 180_000);

type Call = [string, unknown[]];
const friend = (): Call => ["select public.create_friend_match()", []];
const report = (mid: string, reason = "cheating"): Call => ["select public.report_player($1, $2)", [mid, reason]];

/** Run calls as `uid` in one transaction (so the window can't roll over), a savepoint per call. */
async function burst(uid: string, calls: Call[]): Promise<(string | null)[]> {
  return db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [uid]);
    await tx.exec(`set local role authenticated`);
    const out: (string | null)[] = [];
    for (const [sql, params] of calls) {
      await tx.exec("savepoint call");
      try {
        await tx.query(sql, params);
        await tx.exec("release savepoint call");
        out.push(null);
      } catch (e) {
        await tx.exec("rollback to savepoint call");
        out.push((e as Error).message);
      }
    }
    return out;
  });
}

async function finishedMatch(p1 = a, p2 = b) {
  const m = await db.query<{ id: string }>(`insert into matches (mode, status) values ('ranked', 'finished') returning id`);
  const mid = m.rows[0].id;
  await db.query(`insert into match_players (match_id, user_id, elo_before) values ($1, $2, 900), ($1, $3, 900)`, [mid, p1, p2]);
  return mid;
}

async function friendMatches(uid: string) {
  const res = await db.query<{ n: number }>(
    `select count(*)::int as n from matches m join match_players mp on mp.match_id = m.id
      where m.mode = 'friend' and mp.user_id = $1`,
    [uid],
  );
  return res.rows[0].n;
}

async function playerReports(uid: string) {
  const res = await db.query<{ match_id: string; reported_user_id: string; reason: string }>(
    `select match_id, reported_user_id, reason from reports where reporter_id = $1 and kind = 'player' order by id`,
    [uid],
  );
  return res.rows;
}

const backdate = () => db.query(`update private.rate_limits set window_start = window_start - interval '1 day'`);

describe("create_friend_match rate limit", () => {
  test("calls 1..10 succeed, call 11 raises rate_limited and creates no match", async () => {
    const r = await burst(a, Array.from({ length: 11 }, friend));
    expect(r.slice(0, 10)).toEqual(Array(10).fill(null));
    expect(r[10]).toMatch(/rate_limited/);
    expect(await friendMatches(a)).toBe(10);
  });

  test("per user: B is unaffected when A is limited", async () => {
    await burst(a, Array.from({ length: 11 }, friend));
    const r = await burst(b, Array.from({ length: 10 }, friend));
    expect(r).toEqual(Array(10).fill(null));
    expect(await friendMatches(b)).toBe(10);
  });

  test("a new window works again", async () => {
    const r = await burst(a, Array.from({ length: 11 }, friend));
    expect(r[10]).toMatch(/rate_limited/);
    await backdate();
    const { match_id } = await rpc<{ match_id: string }>(db, a, "create_friend_match");
    expect(match_id).toBeTruthy();
    expect(await friendMatches(a)).toBe(11);
  });

  test("normal use: create, then a friend joins", async () => {
    const { match_id, code } = await rpc<{ match_id: string; code: string }>(db, a, "create_friend_match");
    expect(await rpc(db, b, "join_friend_match", [code])).toBe(match_id);
  });
});

describe("report_player rate limit and dedupe", () => {
  test("reports 1..10 succeed, report 11 raises rate_limited and saves nothing", async () => {
    const ms: string[] = [];
    for (let i = 0; i < 11; i++) ms.push(await finishedMatch());
    const r = await burst(a, ms.map((m) => report(m)));
    expect(r.slice(0, 10)).toEqual(Array(10).fill(null));
    expect(r[10]).toMatch(/rate_limited/);
    const rows = await playerReports(a);
    expect(rows).toHaveLength(10);
    expect(rows.some((x) => x.match_id === ms[10])).toBe(false);
  });

  test("per user: B can still report when A is limited", async () => {
    const ms: string[] = [];
    for (let i = 0; i < 11; i++) ms.push(await finishedMatch());
    await burst(a, ms.map((m) => report(m)));
    const r = await burst(b, ms.slice(0, 10).map((m) => report(m)));
    expect(r).toEqual(Array(10).fill(null));
    expect(await playerReports(b)).toHaveLength(10);
  });

  test("a new window works again", async () => {
    const ms: string[] = [];
    for (let i = 0; i < 12; i++) ms.push(await finishedMatch());
    const r = await burst(a, ms.slice(0, 11).map((m) => report(m)));
    expect(r[10]).toMatch(/rate_limited/);
    await backdate();
    await rpc(db, a, "report_player", [ms[11], "later"]);
    expect(await playerReports(a)).toHaveLength(11);
  });

  test("a duplicate report is a quiet no-op that keeps the first row, even with a different reason", async () => {
    const m = await finishedMatch();
    const r = await burst(a, [report(m, "first"), report(m, "first"), report(m, "second")]);
    expect(r).toEqual([null, null, null]);
    expect(await playerReports(a)).toEqual([{ match_id: m, reported_user_id: b, reason: "first" }]);
  });

  test("duplicates don't use quota", async () => {
    const ms: string[] = [];
    for (let i = 0; i < 10; i++) ms.push(await finishedMatch());
    const calls: Call[] = [
      ...Array.from({ length: 15 }, () => report(ms[0])),
      ...ms.slice(1).map((m) => report(m)),
    ];
    const r = await burst(a, calls);
    expect(r).toEqual(Array(calls.length).fill(null));
    expect(await playerReports(a)).toHaveLength(10);
  });

  test("question reports are unaffected by the player-report dedupe and limit", async () => {
    const m = await finishedMatch();
    const q = (await db.query<{ id: string }>(`select id from questions limit 1`)).rows[0].id;
    await db.query(`insert into match_questions (match_id, slot, question_id, points) values ($1, 'A', $2, 1)`, [m, q]);
    await rpc(db, a, "report_question", [m, "A", "Typo"]);
    await rpc(db, a, "report_player", [m, "cheating"]);
    await rpc(db, a, "report_question", [m, "A", "Wrong answer"]);
    const qr = await db.query(`select 1 from reports where reporter_id = $1 and kind = 'question'`, [a]);
    expect(qr.rows).toHaveLength(2);
    expect(await playerReports(a)).toHaveLength(1);
  });

  test("normal use: one report per match from each side", async () => {
    const m = await finishedMatch();
    await rpc(db, a, "report_player", [m, "too fast"]);
    await rpc(db, b, "report_player", [m, "rude"]);
    expect(await playerReports(a)).toEqual([{ match_id: m, reported_user_id: b, reason: "too fast" }]);
    expect(await playerReports(b)).toEqual([{ match_id: m, reported_user_id: a, reason: "rude" }]);
  });

  test("validation errors still come first", async () => {
    const m = await finishedMatch();
    const outsider = await makeUser(db, "outsider");
    await expect(rpc(db, outsider, "report_player", [m, "x"])).rejects.toThrow(/not_participant/);
    const { match_id } = await rpc<{ match_id: string }>(db, a, "create_friend_match");
    await expect(rpc(db, a, "report_player", [match_id, "x"])).rejects.toThrow(/no_opponent/);
  });
});
