import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { createDb, makeUser, rpc, seedQuestions, type Db } from "../db/harness";

// create_friend_match: 10 per player per 10 minutes. report_player: 10 new reports per player per hour,
// and one player report per reporter per match (repeats are quiet no-ops that don't use quota).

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

/**
 * Run calls as `uid` inside ONE transaction, so now() (and so the rate-limit window) can't roll over
 * mid-test. Each call gets a savepoint; returns each call's error message, or null if it succeeded.
 */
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

/** A finished ranked match between p1 and p2, written directly. */
async function finishedMatch(p1 = a, p2 = b) {
  const m = await db.query<{ id: string }>(`insert into matches (mode, status) values ('ranked', 'finished') returning id`);
  const mid = m.rows[0].id;
  await db.query(`insert into match_players (match_id, user_id, elo_before) values ($1, $2, 900), ($1, $3, 900)`, [mid, p1, p2]);
  return mid;
}

const hostedBy = async (uid: string) =>
  (await db.query<{ n: number }>(
    `select count(*)::int as n from matches m join match_players mp on mp.match_id = m.id
      where m.mode = 'friend' and mp.user_id = $1`,
    [uid],
  )).rows[0].n;

const playerReports = async (uid: string) =>
  (await db.query<{ match_id: string; reported_user_id: string; reason: string }>(
    `select match_id, reported_user_id, reason from reports where reporter_id = $1 and kind = 'player' order by id`,
    [uid],
  )).rows;

const backdateWindows = () => db.query(`update private.rate_limits set window_start = window_start - interval '1 day'`);

describe("create_friend_match rate limit", () => {
  test("10 in one window succeed; the 11th raises rate_limited and creates no match", async () => {
    const r = await burst(a, Array.from({ length: 11 }, friend));
    expect(r.slice(0, 10)).toEqual(Array(10).fill(null));
    expect(String(r[10])).toMatch(/rate_limited/);
    expect(await hostedBy(a)).toBe(10);
  });

  test("limits are per player, and a new window starts fresh", async () => {
    const r = await burst(a, Array.from({ length: 11 }, friend));
    expect(String(r[10])).toMatch(/rate_limited/);
    const other = await rpc<{ match_id: string; code: string }>(db, b, "create_friend_match");
    expect(other.code).toMatch(/^[A-Z2-9]{6}$/);
    await backdateWindows();
    const again = await rpc<{ match_id: string; code: string }>(db, a, "create_friend_match");
    expect(again.match_id).toBeTruthy();
    expect(await hostedBy(a)).toBe(11);
  });

  test("normal use still works: create, then a friend joins", async () => {
    const { match_id, code } = await rpc<{ match_id: string; code: string }>(db, a, "create_friend_match");
    expect(await rpc(db, b, "join_friend_match", [code])).toBe(match_id);
  });
});

describe("report_player", () => {
  test("a normal report is saved against the opponent; the other player and question reports are unaffected", async () => {
    const m = await finishedMatch();
    await rpc(db, a, "report_player", [m, "too fast"]);
    expect(await playerReports(a)).toEqual([{ match_id: m, reported_user_id: b, reason: "too fast" }]);
    await rpc(db, b, "report_player", [m, "rude"]);
    expect(await playerReports(b)).toEqual([{ match_id: m, reported_user_id: a, reason: "rude" }]);

    const q = (await db.query<{ id: string }>(`select id from questions limit 1`)).rows[0].id;
    await db.query(`insert into match_questions (match_id, slot, question_id, points) values ($1, 'A', $2, 1)`, [m, q]);
    await rpc(db, a, "report_question", [m, "A", "Typo"]);
    const qr = await db.query(`select 1 from reports where reporter_id = $1 and kind = 'question'`, [a]);
    expect(qr.rows).toHaveLength(1);
  });

  test("a repeat report by the same reporter on the same match is a quiet no-op, whatever the reason", async () => {
    const m = await finishedMatch();
    await rpc(db, a, "report_player", [m, "first"]);
    await rpc(db, a, "report_player", [m, "first"]);
    await rpc(db, a, "report_player", [m, "second"]);
    expect(await playerReports(a)).toEqual([{ match_id: m, reported_user_id: b, reason: "first" }]);
  });

  test("10 new reports per window; repeats don't use quota; the 11th new one is refused and saves nothing", async () => {
    const ms: string[] = [];
    for (let i = 0; i < 11; i++) ms.push(await finishedMatch());
    const calls: Call[] = [
      ...Array.from({ length: 12 }, (_, i) => report(ms[0], `tap ${i}`)), // 1 new + 11 repeats
      ...ms.slice(1, 10).map((m) => report(m)), // 9 more new: 10 in total
      report(ms[10]), // 11th new
    ];
    const r = await burst(a, calls);
    expect(r.slice(0, 21)).toEqual(Array(21).fill(null));
    expect(String(r[21])).toMatch(/rate_limited/);
    const rows = await playerReports(a);
    expect(rows).toHaveLength(10);
    expect(rows.filter((x) => x.match_id === ms[0])).toEqual([{ match_id: ms[0], reported_user_id: b, reason: "tap 0" }]);
    expect(rows.some((x) => x.match_id === ms[10])).toBe(false);
  });

  test("limits are per reporter, and a new window starts fresh", async () => {
    const ms: string[] = [];
    for (let i = 0; i < 12; i++) ms.push(await finishedMatch());
    const r = await burst(a, ms.slice(0, 11).map((m) => report(m)));
    expect(String(r[10])).toMatch(/rate_limited/);
    await rpc(db, b, "report_player", [ms[10], "from bob"]);
    expect(await playerReports(b)).toHaveLength(1);
    await backdateWindows();
    await rpc(db, a, "report_player", [ms[11], "next window"]);
    expect(await playerReports(a)).toHaveLength(11);
  });

  test("existing checks, security definer, search_path and grants are kept", async () => {
    const m = await finishedMatch();
    const outsider = await makeUser(db, "outsider");
    await expect(rpc(db, outsider, "report_player", [m, "x"])).rejects.toThrow(/not_participant/);
    const { match_id } = await rpc<{ match_id: string }>(db, a, "create_friend_match");
    await expect(rpc(db, a, "report_player", [match_id, "x"])).rejects.toThrow(/no_opponent/);

    const fns = await db.query<{ proname: string; prosecdef: boolean; proconfig: string[] | null; anon: boolean; authd: boolean }>(
      `select p.proname, p.prosecdef, p.proconfig,
              has_function_privilege('anon', p.oid, 'execute') as anon,
              has_function_privilege('authenticated', p.oid, 'execute') as authd
         from pg_proc p where p.pronamespace = 'public'::regnamespace
          and p.proname in ('create_friend_match', 'report_player') order by p.proname`,
    );
    expect(fns.rows.map((f) => f.proname)).toEqual(["create_friend_match", "report_player"]);
    for (const f of fns.rows) {
      expect(f.prosecdef).toBe(true);
      expect((f.proconfig ?? []).some((c) => /^search_path=public, private, pg_temp$/.test(c))).toBe(true);
      expect(f.anon).toBe(false);
      expect(f.authd).toBe(true);
    }
  });
});

describe("db tests", () => {
  test("tests/db/rate_limits.test.ts exists and checks rate_limited", () => {
    const file = join(__dirname, "../db/rate_limits.test.ts");
    expect(existsSync(file)).toBe(true);
    const src = readFileSync(file, "utf8");
    expect(src).toMatch(/rate_limited/);
    expect(src).toMatch(/create_friend_match/);
    expect(src).toMatch(/report_player/);
  });
});
