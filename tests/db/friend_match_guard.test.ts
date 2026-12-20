import { beforeEach, describe, expect, test } from "vitest";
import { answerFor, createDb, makeUser, rpc, seedQuestions, startedAgo, type Db } from "./harness";

// Friend match guard: join_friend_match removes the caller from the ranked queue, and refuses
// (already_in_match) a caller who is already in another active match.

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
      `select m.status, (select count(*)::int from match_players where match_id = m.id) as n
         from matches m where m.id = $1`,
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

async function answerAll(uid: string, mid: string) {
  for (const slot of ["A", "B", "C"]) {
    const right = await answerFor(db, mid, slot);
    const res = await rpc<{ status: string }>(db, uid, "submit_answer", [mid, slot, right]);
    expect(res.status).toBe("ok");
  }
}

/** Waits 31s in the queue alone, then gets an async match against a ghost. */
async function ghostMatch(uid: string) {
  expect(await rpc(db, uid, "join_queue")).toBeNull();
  await db.query(`update queue set joined_at = now() - interval '31 seconds' where user_id = $1`, [uid]);
  const amid = await rpc<string>(db, uid, "join_queue");
  expect(amid).toBeTruthy();
  return amid!;
}

describe("queue", () => {
  test("a queued player who joins a friend match leaves the queue; the match goes active with 2 players", async () => {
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
  test("a player in an active ranked match gets already_in_match; the friend match stays waiting", async () => {
    const b = await makeUser(db, "bob");
    const c = await makeUser(db, "carol");
    const ranked = await rankedPair(c, b);
    const { match_id, code } = await hostGame("alice");
    expect((await errorOf(rpc(db, b, "join_friend_match", [code])))?.message).toMatch(/already_in_match/);
    expect(await friendState(match_id)).toEqual({ status: "waiting", n: 1 });
    const seats = await db.query<{ match_id: string }>(`select match_id from match_players where user_id = $1`, [b]);
    expect(seats.rows.map((r) => r.match_id)).toEqual([ranked]);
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

  test("rejoining the same friend match returns its id, for the host while waiting and the guest after joining", async () => {
    const { host, match_id, code } = await hostGame("alice");
    expect(await rpc(db, host, "join_friend_match", [code])).toBe(match_id);
    expect(await friendState(match_id)).toEqual({ status: "waiting", n: 1 });
    const b = await makeUser(db, "bob");
    expect(await rpc(db, b, "join_friend_match", [code])).toBe(match_id);
    // The guest is now in this active match; rejoining it is still fine.
    expect(await rpc(db, b, "join_friend_match", [code])).toBe(match_id);
    expect(await rpc(db, host, "join_friend_match", [code])).toBe(match_id);
    expect(await friendState(match_id)).toEqual({ status: "active", n: 2 });
  });

  test("an expired match (still 'active', past ends_at) doesn't block", async () => {
    const b = await makeUser(db, "bob");
    const c = await makeUser(db, "carol");
    const expired = await rankedPair(c, b);
    await startedAgo(db, expired, 400);
    expect((await db.query<{ status: string }>(`select status from matches where id = $1`, [expired])).rows[0].status).toBe(
      "active",
    );
    const { match_id, code } = await hostGame("alice");
    expect(await rpc(db, b, "join_friend_match", [code])).toBe(match_id);
  });

  test("finished and void matches don't block", async () => {
    const d = await makeUser(db, "dave");
    const e = await makeUser(db, "dana");
    const done = await rankedPair(e, d);
    await startedAgo(db, done, 400);
    await rpc(db, d, "finish_match", [done]);
    expect((await db.query<{ status: string }>(`select status from matches where id = $1`, [done])).rows[0].status).not.toBe(
      "active",
    );
    const first = await hostGame("carl");
    expect(await rpc(db, d, "join_friend_match", [first.code])).toBe(first.match_id);

    const f = await makeUser(db, "fay");
    const g = await makeUser(db, "gus");
    const voided = await rankedPair(g, f);
    await db.query(`update matches set status = 'void' where id = $1`, [voided]);
    const second = await hostGame("hal");
    expect(await rpc(db, f, "join_friend_match", [second.code])).toBe(second.match_id);
  });

  test("a recorded run used as someone else's ghost doesn't block the recorded player", async () => {
    // A live ranked run seeds the ghost pool.
    const a = await makeUser(db, "alice");
    const b = await makeUser(db, "bob");
    const mid = await rankedPair(a, b);
    await startedAgo(db, mid, 60);
    await answerAll(a, mid);
    await answerAll(b, mid);

    // carl records an async run, then that run is taken out of play as his own match.
    const carl = await makeUser(db, "carl");
    const carlMatch = await ghostMatch(carl);
    await startedAgo(db, carlMatch, 60);
    await answerAll(carl, carlMatch);
    await db.query(`update matches set status = 'finished' where id = $1`, [carlMatch]);

    // Leave only carl's run in the pool; dana's async match uses carl as a ghost.
    await db.query(`update matches set forfeited_by = $1 where id = $2`, [a, mid]);
    const dana = await makeUser(db, "dana");
    const danaMatch = await ghostMatch(dana);
    const ghostSeat = await db.query<{ is_ghost: boolean }>(
      `select mp.is_ghost from match_players mp join matches m on m.id = mp.match_id
        where mp.match_id = $1 and mp.user_id = $2 and m.status = 'active' and m.ends_at > now()`,
      [danaMatch, carl],
    );
    expect(ghostSeat.rows).toEqual([{ is_ghost: true }]);

    const { match_id, code } = await hostGame("eve");
    expect(await rpc(db, carl, "join_friend_match", [code])).toBe(match_id);
  });

  test("hosting your own waiting friend game doesn't block joining another", async () => {
    const b = await makeUser(db, "bob");
    await rpc(db, b, "create_friend_match");
    const { match_id, code } = await hostGame("alice");
    expect(await rpc(db, b, "join_friend_match", [code])).toBe(match_id);
  });
});

describe("existing errors", () => {
  test("invalid_code, match_full and banned behave as before, and keep the queue row", async () => {
    const b = await makeUser(db, "bob");
    expect((await errorOf(rpc(db, b, "join_friend_match", ["ZZZZZZ"])))?.message).toMatch(/invalid_code/);

    const { code } = await hostGame("alice");
    await rpc(db, b, "join_friend_match", [code]);
    const c = await makeUser(db, "carol");
    await db.query(`insert into queue (user_id, elo) values ($1, 900)`, [c]);
    expect((await errorOf(rpc(db, c, "join_friend_match", [code])))?.message).toMatch(/match_full/);
    expect(await queueRows(c)).toBe(1);
    await db.query(`delete from queue where user_id = $1`, [c]);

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
    const r = await db.query<{ anon: boolean; authd: boolean; pub: boolean }>(
      `select has_function_privilege('anon', 'public.join_friend_match(text)', 'execute') as anon,
              has_function_privilege('authenticated', 'public.join_friend_match(text)', 'execute') as authd,
              exists (
                select 1 from pg_proc p, aclexplode(p.proacl) a
                 where p.oid = 'public.join_friend_match(text)'::regprocedure and a.grantee = 0
              ) as pub`,
    );
    expect(r.rows[0]).toEqual({ anon: false, authd: true, pub: false });
  });
});
