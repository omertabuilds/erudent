import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { createDb, makeUser, rpc, seedQuestions, startedAgo, type Db } from "../db/harness";

// join_friend_match leaves the ranked queue, and refuses a player who is already in an active match.

let db: Db;

beforeEach(async () => {
  db = await createDb();
  await seedQuestions(db);
}, 180_000);

async function errorOf(p: Promise<unknown>): Promise<Error | null> {
  try {
    await p;
    return null;
  } catch (e) {
    return e as Error;
  }
}

const queueRows = async (uid: string) =>
  (await db.query(`select 1 from queue where user_id = $1`, [uid])).rows.length;

const friendState = async (mid: string) =>
  (
    await db.query<{ status: string; n: number }>(
      `select m.status, (select count(*)::int from match_players where match_id = m.id) as n from matches m where m.id = $1`,
      [mid],
    )
  ).rows[0];

async function hostGame(name: string) {
  const host = await makeUser(db, name);
  const g = await rpc<{ match_id: string; code: string }>(db, host, "create_friend_match");
  return { host, ...g };
}

/** x waits in the queue, y joins: an active ranked match. */
async function rankedPair(x: string, y: string) {
  expect(await rpc(db, x, "join_queue")).toBeNull();
  const mid = await rpc<string>(db, y, "join_queue");
  expect(mid).toBeTruthy();
  return mid;
}

describe("queue", () => {
  test("a queued player who joins a friend match leaves the queue and is in the match", async () => {
    const b = await makeUser(db, "bob");
    expect(await rpc(db, b, "join_queue")).toBeNull();
    expect(await queueRows(b)).toBe(1);
    const { match_id, code } = await hostGame("alice");
    expect(await rpc(db, b, "join_friend_match", [code])).toBe(match_id);
    expect(await queueRows(b)).toBe(0);
    expect(await friendState(match_id)).toEqual({ status: "active", n: 2 });
  });
});

describe("active match guard", () => {
  test("a player in an active match is refused with already_in_match; the friend match is unchanged", async () => {
    const b = await makeUser(db, "bob");
    const c = await makeUser(db, "carol");
    await rankedPair(c, b);
    const { match_id, code } = await hostGame("alice");
    const err = await errorOf(rpc(db, b, "join_friend_match", [code]));
    expect(err).not.toBeNull();
    expect(err!.message).toMatch(/already_in_match/);
    expect(await friendState(match_id)).toEqual({ status: "waiting", n: 1 });
    expect((await db.query(`select 1 from match_players where user_id = $1`, [b])).rows.length).toBe(1);
  });

  test("a refused join leaves the caller's queue row intact", async () => {
    const b = await makeUser(db, "bob");
    const c = await makeUser(db, "carol");
    await rankedPair(c, b);
    await db.query(`insert into queue (user_id, elo) values ($1, 900)`, [b]);
    const { code } = await hostGame("alice");
    expect((await errorOf(rpc(db, b, "join_friend_match", [code])))?.message).toMatch(/already_in_match/);
    expect(await queueRows(b)).toBe(1);
  });

  test("re-joining the friend match you're already in returns its id", async () => {
    const { host, match_id, code } = await hostGame("alice");
    expect(await rpc(db, host, "join_friend_match", [code])).toBe(match_id);
    expect(await friendState(match_id)).toEqual({ status: "waiting", n: 1 });
    const b = await makeUser(db, "bob");
    expect(await rpc(db, b, "join_friend_match", [code])).toBe(match_id);
    expect(await rpc(db, b, "join_friend_match", [code])).toBe(match_id);
    expect(await friendState(match_id)).toEqual({ status: "active", n: 2 });
  });

  test("an expired or finished match doesn't block", async () => {
    const b = await makeUser(db, "bob");
    const c = await makeUser(db, "carol");
    const expired = await rankedPair(c, b);
    await startedAgo(db, expired, 400); // still 'active' but past ends_at
    const first = await hostGame("alice");
    expect(await rpc(db, b, "join_friend_match", [first.code])).toBe(first.match_id);

    const d = await makeUser(db, "dave");
    const e = await makeUser(db, "dana");
    const done = await rankedPair(e, d);
    await startedAgo(db, done, 400);
    await rpc(db, d, "finish_match", [done]);
    const second = await hostGame("carl");
    expect(await rpc(db, d, "join_friend_match", [second.code])).toBe(second.match_id);
  });

  test("hosting your own waiting friend game doesn't block joining another", async () => {
    const b = await makeUser(db, "bob");
    await rpc(db, b, "create_friend_match");
    const { match_id, code } = await hostGame("alice");
    expect(await rpc(db, b, "join_friend_match", [code])).toBe(match_id);
  });
});

describe("existing errors", () => {
  test("invalid_code, match_full and banned still behave as before", async () => {
    const b = await makeUser(db, "bob");
    expect((await errorOf(rpc(db, b, "join_friend_match", ["ZZZZZZ"])))?.message).toMatch(/invalid_code/);

    const { code } = await hostGame("alice");
    await rpc(db, b, "join_friend_match", [code]);
    const c = await makeUser(db, "carol");
    expect((await errorOf(rpc(db, c, "join_friend_match", [code])))?.message).toMatch(/match_full/);

    const d = await makeUser(db, "dave");
    await rpc(db, d, "join_queue");
    await db.query(
      `insert into bans (user_id, starts_at, ends_at, flag_count) values ($1, now() - interval '1 minute', null, 9)`,
      [d],
    );
    const other = await hostGame("carl");
    expect((await errorOf(rpc(db, d, "join_friend_match", [other.code])))?.message).toMatch(/banned/);
    expect(await queueRows(d)).toBe(1);
    expect(await friendState(other.match_id)).toEqual({ status: "waiting", n: 1 });
  });

  test("grants are unchanged", async () => {
    const r = await db.query<{ anon: boolean; authd: boolean }>(
      `select has_function_privilege('anon', 'public.join_friend_match(text)', 'execute') as anon,
              has_function_privilege('authenticated', 'public.join_friend_match(text)', 'execute') as authd`,
    );
    expect(r.rows[0]).toEqual({ anon: false, authd: true });
  });
});

describe("db tests", () => {
  test("tests/db/friend_match_guard.test.ts exists and covers the guard", () => {
    const file = join(__dirname, "../db/friend_match_guard.test.ts");
    expect(existsSync(file)).toBe(true);
    const src = readFileSync(file, "utf8");
    expect(src).toMatch(/already_in_match/);
    expect(src).toMatch(/queue/);
  });
});
