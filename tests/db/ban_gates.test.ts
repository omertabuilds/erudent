import { beforeAll, describe, expect, test } from "vitest";
import { asUser, createDb, makeUser, rpc, seedQuestions, type Db } from "./harness";

// Ban gates: banned players can't join_queue, create_friend_match or join_friend_match,
// and are left off get_leaderboard / get_player_place with dense places.

let db: Db;
let users = 0;

beforeAll(async () => {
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

const user = (elo?: number, played?: number) => makeUser(db, `gate${users++}`, elo, played);

const ban = (uid: string, startsAt: string, endsAt: string | null) =>
  db.query(
    `insert into bans (user_id, starts_at, ends_at, flag_count) values ($1, ${startsAt}, ${endsAt ?? "null"}, 3)`,
    [uid],
  );
const banPermanent = (uid: string) => ban(uid, "now() - interval '1 minute'", null);
const revokeBans = (uid: string) => db.query(`update bans set revoked_at = now() where user_id = $1`, [uid]);

const queueRows = async (uid: string) =>
  (await db.query(`select 1 from queue where user_id = $1`, [uid])).rows.length;
const matchesOf = async (uid: string) =>
  (await db.query(`select 1 from match_players where user_id = $1`, [uid])).rows.length;

describe("ban_gates: duels", () => {
  test("a banned player can't join_queue and leaves no queue row", async () => {
    const a = await user();
    await banPermanent(a);
    const err = await errorOf(rpc(db, a, "join_queue"));
    expect(err?.message).toBe("banned");
    expect(err?.detail).toBe("permanent");
    expect(await queueRows(a)).toBe(0);
  });

  test("create_friend_match is blocked and the detail is the ISO ends_at", async () => {
    const a = await user();
    await ban(a, "now() - interval '1 minute'", "'2099-01-01T00:00:00Z'");
    const err = await errorOf(rpc(db, a, "create_friend_match"));
    expect(err?.message).toBe("banned");
    expect(err?.detail).toBe("2099-01-01T00:00:00.000Z");
    expect(await matchesOf(a)).toBe(0);
  });

  test("join_friend_match is blocked and the match stays waiting with 1 player", async () => {
    const host = await user();
    const b = await user();
    const { match_id, code } = await rpc<{ match_id: string; code: string }>(db, host, "create_friend_match");
    await banPermanent(b);
    const err = await errorOf(rpc(db, b, "join_friend_match", [code]));
    expect(err?.message).toBe("banned");
    const m = await db.query<{ status: string; n: number }>(
      `select m.status, (select count(*)::int from match_players where match_id = m.id) as n
         from matches m where m.id = $1`,
      [match_id],
    );
    expect(m.rows[0]).toEqual({ status: "waiting", n: 1 });
  });

  test("the ban check runs before the rate limit", async () => {
    const a = await user();
    await db.query(
      `insert into private.rate_limits (bucket, caller, window_start, hits)
       values ('friend_match', $1, to_timestamp(floor(extract(epoch from now()) / 600) * 600), 1000)`,
      [a],
    );
    await banPermanent(a);
    const err = await errorOf(rpc(db, a, "create_friend_match"));
    expect(err?.message).toBe("banned");
  });

  test("a queued player who gets banned isn't matched", async () => {
    const a = await user(5000);
    const b = await user(5000);
    expect(await rpc(db, a, "join_queue")).toBeNull();
    await banPermanent(a);
    expect(await rpc(db, b, "join_queue")).toBeNull();
    expect(await matchesOf(b)).toBe(0);
    await db.query(`delete from queue where user_id in ($1, $2)`, [a, b]);
  });

  test("expired, revoked and future-dated bans don't block", async () => {
    const expired = await user();
    const revoked = await user();
    const future = await user();
    await ban(expired, "now() - interval '4 days'", "now() - interval '1 day'");
    await banPermanent(revoked);
    await revokeBans(revoked);
    await ban(future, "now() + interval '1 day'", "now() + interval '4 days'");
    for (const uid of [expired, revoked, future]) {
      const { code } = await rpc<{ match_id: string; code: string }>(db, uid, "create_friend_match");
      expect(code).toMatch(/^[A-Z2-9]{6}$/);
    }
    expect(await rpc(db, revoked, "join_queue")).toBeNull();
    expect(await queueRows(revoked)).toBe(1);
    await db.query(`delete from queue where user_id = $1`, [revoked]);
  });
});

describe("ban_gates: get_leaderboard", () => {
  test("banned players are left off with dense places and return after revoke", async () => {
    const board = async () =>
      asUser<{ place: number; username: string }>(db, null, `select place, username from public.get_leaderboard(100)`);
    const place = async (name: string) =>
      (await asUser<{ p: number | null }>(db, null, `select public.get_player_place($1) as p`, [name]))[0].p;

    const top = await makeUser(db, "lb_top", 1500, 20);
    await makeUser(db, "lb_mid", 1400, 15);
    await makeUser(db, "lb_low", 1300, 12);
    await banPermanent(top);

    expect(await board()).toEqual([
      { place: 1, username: "lb_mid" },
      { place: 2, username: "lb_low" },
    ]);
    expect(await place("lb_top")).toBeNull();
    expect(await place("lb_mid")).toBe(1);

    await revokeBans(top);
    expect(await board()).toEqual([
      { place: 1, username: "lb_top" },
      { place: 2, username: "lb_mid" },
      { place: 3, username: "lb_low" },
    ]);
    expect(await place("lb_top")).toBe(1);
  });
});
