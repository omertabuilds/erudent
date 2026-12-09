import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { asUser, createDb, makeUser, rpc, seedQuestions, type Db } from "../db/harness";

// Banned players (private.active_ban) can't queue or play friend duels, and drop off the leaderboard.

let db: Db;

beforeEach(async () => {
  db = await createDb();
  await seedQuestions(db, 1);
}, 180_000);

type DbError = Error & { detail?: string };

async function errorOf(p: Promise<unknown>): Promise<DbError | null> {
  try {
    await p;
    return null;
  } catch (e) {
    return e as DbError;
  }
}

const banPermanent = (uid: string) =>
  db.query(`insert into bans (user_id, starts_at, ends_at, flag_count) values ($1, now() - interval '1 minute', null, 9)`, [uid]);
const banUntil2099 = (uid: string) =>
  db.query(
    `insert into bans (user_id, starts_at, ends_at, flag_count) values ($1, now() - interval '1 minute', '2099-01-01T00:00:00Z', 3)`,
    [uid],
  );
const revokeBans = (uid: string) => db.query(`update bans set revoked_at = now() where user_id = $1`, [uid]);

const queueRows = async (uid: string) =>
  (await db.query(`select 1 from queue where user_id = $1`, [uid])).rows.length;
const matchesOf = async (uid: string) =>
  (await db.query(`select 1 from match_players where user_id = $1`, [uid])).rows.length;

describe("queue and duel gates", () => {
  test("a banned player can't join the queue, and leaves no queue row", async () => {
    const a = await makeUser(db, "alice");
    await banPermanent(a);
    const err = await errorOf(rpc(db, a, "join_queue"));
    expect(err).not.toBeNull();
    expect(err!.message).toMatch(/banned/);
    expect(err!.detail).toBe("permanent");
    expect(await queueRows(a)).toBe(0);
  });

  test("a banned player can't create a friend duel; the error carries ends_at", async () => {
    const a = await makeUser(db, "alice");
    await banUntil2099(a);
    const err = await errorOf(rpc(db, a, "create_friend_match"));
    expect(err).not.toBeNull();
    expect(err!.message).toMatch(/banned/);
    expect(new Date(String(err!.detail)).toISOString()).toBe("2099-01-01T00:00:00.000Z");
    expect(await matchesOf(a)).toBe(0);
  });

  test("a banned player can't join a friend duel", async () => {
    const host = await makeUser(db, "alice");
    const b = await makeUser(db, "bob");
    const { match_id, code } = await rpc<{ match_id: string; code: string }>(db, host, "create_friend_match");
    await banPermanent(b);
    const err = await errorOf(rpc(db, b, "join_friend_match", [code]));
    expect(err).not.toBeNull();
    expect(err!.message).toMatch(/banned/);
    const m = await db.query<{ status: string; n: number }>(
      `select m.status, (select count(*)::int from match_players where match_id = m.id) as n from matches m where m.id = $1`,
      [match_id],
    );
    expect(m.rows[0]).toEqual({ status: "waiting", n: 1 });
  });

  test("the ban check runs before the rate limit", async () => {
    const a = await makeUser(db, "alice");
    await db.query(
      `insert into private.rate_limits (bucket, caller, window_start, hits)
       values ('friend_match', $1, to_timestamp(floor(extract(epoch from now()) / 600) * 600), 1000)`,
      [a],
    );
    await banPermanent(a);
    const err = await errorOf(rpc(db, a, "create_friend_match"));
    expect(err).not.toBeNull();
    expect(err!.message).toMatch(/banned/);
    expect(err!.message).not.toMatch(/rate_limited/);
  });

  test("a player banned while queued isn't matched", async () => {
    const a = await makeUser(db, "alice");
    const b = await makeUser(db, "bob");
    expect(await rpc(db, a, "join_queue")).toBeNull();
    await banPermanent(a);
    expect(await rpc(db, b, "join_queue")).toBeNull();
    expect(await matchesOf(b)).toBe(0);
    expect((await errorOf(rpc(db, a, "join_queue")))?.message).toMatch(/banned/);
  });

  test("expired, revoked and not-yet-started bans don't block", async () => {
    const expired = await makeUser(db, "alice");
    const revoked = await makeUser(db, "bob");
    const future = await makeUser(db, "carol");
    await db.query(
      `insert into bans (user_id, starts_at, ends_at, flag_count) values ($1, now() - interval '4 days', now() - interval '1 day', 3)`,
      [expired],
    );
    await banPermanent(revoked);
    await revokeBans(revoked);
    await db.query(
      `insert into bans (user_id, starts_at, ends_at, flag_count) values ($1, now() + interval '1 day', now() + interval '4 days', 3)`,
      [future],
    );
    for (const uid of [expired, revoked, future]) {
      const { code } = await rpc<{ match_id: string; code: string }>(db, uid, "create_friend_match");
      expect(code).toMatch(/^[A-Z2-9]{6}$/);
    }
    expect(await rpc(db, expired, "join_queue")).toBeNull();
    expect(await queueRows(expired)).toBe(1);
  });

  test("after a ban is revoked the player can queue again", async () => {
    const a = await makeUser(db, "alice");
    await banPermanent(a);
    expect((await errorOf(rpc(db, a, "join_queue")))?.message).toMatch(/banned/);
    await revokeBans(a);
    expect(await rpc(db, a, "join_queue")).toBeNull();
    expect(await queueRows(a)).toBe(1);
  });
});

describe("leaderboard", () => {
  const board = async () =>
    asUser<{ place: number; username: string }>(db, null, `select place, username from public.get_leaderboard(100)`);
  const place = async (name: string) =>
    (await asUser<{ p: number | null }>(db, null, `select public.get_player_place($1) as p`, [name]))[0].p;

  test("banned players are left out and places stay dense; they return once the ban is revoked", async () => {
    const top = await makeUser(db, "alice", 1500, 20);
    await makeUser(db, "bob", 1400, 15);
    await makeUser(db, "carol", 1300, 12);
    await makeUser(db, "dave", 1600, 2);
    await banPermanent(top);

    expect(await board()).toEqual([
      { place: 1, username: "bob" },
      { place: 2, username: "carol" },
    ]);
    expect(await place("alice")).toBeNull();
    expect(await place("bob")).toBe(1);
    expect(await place("carol")).toBe(2);
    expect(await place("dave")).toBeNull();

    await revokeBans(top);
    expect(await board()).toEqual([
      { place: 1, username: "alice" },
      { place: 2, username: "bob" },
      { place: 3, username: "carol" },
    ]);
    expect(await place("alice")).toBe(1);
  });

  test("an expired ban doesn't hide a player", async () => {
    const a = await makeUser(db, "alice", 1500, 20);
    await db.query(
      `insert into bans (user_id, starts_at, ends_at, flag_count) values ($1, now() - interval '4 days', now() - interval '1 day', 3)`,
      [a],
    );
    expect(await board()).toEqual([{ place: 1, username: "alice" }]);
  });
});

describe("grants", () => {
  test("the five functions keep their grants", async () => {
    const fns = await db.query<{ proname: string; anon: boolean; authd: boolean }>(
      `select p.proname,
              has_function_privilege('anon', p.oid, 'execute') as anon,
              has_function_privilege('authenticated', p.oid, 'execute') as authd
         from pg_proc p where p.pronamespace = 'public'::regnamespace
          and p.proname in ('join_queue', 'create_friend_match', 'join_friend_match', 'get_leaderboard', 'get_player_place')
        order by p.proname`,
    );
    expect(fns.rows).toEqual([
      { proname: "create_friend_match", anon: false, authd: true },
      { proname: "get_leaderboard", anon: true, authd: true },
      { proname: "get_player_place", anon: true, authd: true },
      { proname: "join_friend_match", anon: false, authd: true },
      { proname: "join_queue", anon: false, authd: true },
    ]);
  });
});

describe("db tests", () => {
  test("tests/db/ban_gates.test.ts exists and covers the gates", () => {
    const file = join(__dirname, "../db/ban_gates.test.ts");
    expect(existsSync(file)).toBe(true);
    const src = readFileSync(file, "utf8");
    expect(src).toMatch(/banned/);
    expect(src).toMatch(/get_leaderboard/);
    expect(src).toMatch(/join_friend_match/);
  });
});
