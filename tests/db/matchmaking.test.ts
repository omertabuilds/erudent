import { beforeEach, describe, expect, test } from "vitest";
import { answerFor, createDb, makeUser, rpc, seedQuestions, startedAgo, type Db } from "./harness";

// Matchmaking and friend paths covered.
// Before (game.test.ts): 300 apart matches only after 15 s; more than 400 apart never matches live;
//   players who stopped polling are skipped; an active match is resumed; ghost match after 30 s plays a recorded
//   run and only your Elo moves; a ghost run becomes a ghost for the next player; empty async runs aren't reused;
//   no recorded run keeps waiting; friend invite code (lower-case join, match_full, no Elo change);
//   host lobby isn't a disconnect; unknown code is rejected.
// After (this file): ranked pairing details (players, ghost flags, mode, status, questions, queue emptied);
//   re-joining while queued (one row, joined_at kept, last_poll refreshed); closest Elo preferred;
//   ghost fallback (not before 30 s, async match, ghost opponent, queue row removed, nothing to play keeps waiting);
//   friend happy path (code format, waiting match, padded join, active with 3 questions);
//   invalid and expired codes; the host joining their own match.

let db: Db;

beforeEach(async () => {
  db = await createDb();
  await seedQuestions(db);
}, 180_000);

const count = async (sql: string, params: unknown[] = []) =>
  (await db.query<{ n: number }>(`select count(*)::int n from ${sql}`, params)).rows[0].n;

async function finishedRanked() {
  const a = await makeUser(db, "alice");
  const b = await makeUser(db, "bob");
  await rpc(db, a, "join_queue");
  const mid = await rpc<string>(db, b, "join_queue");
  await startedAgo(db, mid, 60);
  for (const [uid, right] of [[a, true], [b, false]] as const) {
    for (const slot of ["A", "B", "C"]) {
      const ans = await answerFor(db, mid, slot);
      await rpc(db, uid, "submit_answer", [mid, slot, right ? ans : String(Number(ans) + 1)]);
    }
  }
  return mid;
}

describe("join_queue pairing", () => {
  test("two equal players are paired into an active ranked match", async () => {
    const a = await makeUser(db, "alice");
    const b = await makeUser(db, "bob");
    expect(await rpc(db, a, "join_queue")).toBeNull();
    const mid = await rpc<string>(db, b, "join_queue");
    expect(mid).toBeTruthy();

    const players = await db.query<{ user_id: string; is_ghost: boolean }>(
      `select user_id, is_ghost from match_players where match_id = $1`, [mid]);
    expect(players.rows.map((p) => p.user_id).sort()).toEqual([a, b].sort());
    expect(players.rows.every((p) => !p.is_ghost)).toBe(true);
    const m = await db.query<{ mode: string; status: string }>(`select mode, status from matches where id = $1`, [mid]);
    expect(m.rows[0]).toEqual({ mode: "ranked", status: "active" });
    expect(await count(`match_questions where match_id = $1`, [mid])).toBe(3);
    expect(await count(`queue`)).toBe(0);
  });

  test("re-joining while queued keeps one row, keeps joined_at, refreshes last_poll", async () => {
    const a = await makeUser(db, "alice");
    expect(await rpc(db, a, "join_queue")).toBeNull();
    await db.query(`update queue set joined_at = now() - interval '5 seconds', last_poll = now() - interval '5 seconds'`);
    const before = (await db.query<{ joined_at: string; last_poll: string }>(`select joined_at, last_poll from queue`)).rows[0];

    expect(await rpc(db, a, "join_queue")).toBeNull();
    expect(await count(`queue`)).toBe(1);
    const after = (await db.query<{ joined_at: string; last_poll: string }>(`select joined_at, last_poll from queue`)).rows[0];
    expect(new Date(after.joined_at).getTime()).toBe(new Date(before.joined_at).getTime());
    expect(new Date(after.last_poll).getTime()).toBeGreaterThan(new Date(before.last_poll).getTime());
  });

  test("the closest Elo is preferred when two opponents are waiting", async () => {
    const far = await makeUser(db, "far", 1090);
    const near = await makeUser(db, "near", 950);
    const me = await makeUser(db, "joiner", 900);
    await db.query(`insert into queue (user_id, elo) values ($1, 1090), ($2, 950)`, [far, near]);

    const mid = await rpc<string>(db, me, "join_queue");
    expect(mid).toBeTruthy();
    const players = await db.query<{ user_id: string }>(`select user_id from match_players where match_id = $1`, [mid]);
    expect(players.rows.map((p) => p.user_id).sort()).toEqual([me, near].sort());
    const left = await db.query<{ user_id: string }>(`select user_id from queue`);
    expect(left.rows.map((r) => r.user_id)).toEqual([far]);
  });
});

describe("join_queue ghost fallback", () => {
  test("before 30 s alone you keep waiting, even with a recorded run available", async () => {
    await finishedRanked();
    const carl = await makeUser(db, "carl");
    expect(await rpc(db, carl, "join_queue")).toBeNull();
    await db.query(`update queue set joined_at = now() - interval '29 seconds' where user_id = $1`, [carl]);
    expect(await rpc(db, carl, "join_queue")).toBeNull();
    expect(await count(`queue where user_id = $1`, [carl])).toBe(1);
  });

  test("after 30 s alone you get an async match against a ghost and leave the queue", async () => {
    await finishedRanked();
    const carl = await makeUser(db, "carl");
    expect(await rpc(db, carl, "join_queue")).toBeNull();
    await db.query(`update queue set joined_at = now() - interval '31 seconds' where user_id = $1`, [carl]);
    const mid = await rpc<string>(db, carl, "join_queue");
    expect(mid).toBeTruthy();

    const m = await db.query<{ mode: string }>(`select mode from matches where id = $1`, [mid]);
    expect(m.rows[0].mode).toBe("async");
    const players = await db.query<{ user_id: string; is_ghost: boolean }>(
      `select user_id, is_ghost from match_players where match_id = $1`, [mid]);
    expect(players.rows).toHaveLength(2);
    expect(players.rows.find((p) => p.user_id === carl)?.is_ghost).toBe(false);
    expect(players.rows.filter((p) => p.user_id !== carl).every((p) => p.is_ghost)).toBe(true);
    expect(await count(`queue where user_id = $1`, [carl])).toBe(0);
  });

  test("with no recorded run the player keeps waiting and stays queued", async () => {
    const carl = await makeUser(db, "carl");
    await rpc(db, carl, "join_queue");
    await db.query(`update queue set joined_at = now() - interval '60 seconds'`);
    expect(await rpc(db, carl, "join_queue")).toBeNull();
    expect(await count(`queue where user_id = $1`, [carl])).toBe(1);
  });
});

describe("friend matches", () => {
  test("create returns a code and a waiting match; a padded lower-case code joins it", async () => {
    const a = await makeUser(db, "alice");
    const b = await makeUser(db, "bob");
    const { match_id, code } = await rpc<{ match_id: string; code: string }>(db, a, "create_friend_match");
    expect(code).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/);
    const waiting = await db.query<{ mode: string; status: string }>(`select mode, status from matches where id = $1`, [match_id]);
    expect(waiting.rows[0]).toEqual({ mode: "friend", status: "waiting" });
    expect(await count(`match_players where match_id = $1`, [match_id])).toBe(1);

    expect(await rpc(db, b, "join_friend_match", [`  ${code.toLowerCase()} `])).toBe(match_id);
    const active = await db.query<{ status: string }>(`select status from matches where id = $1`, [match_id]);
    expect(active.rows[0].status).toBe("active");
    expect(await count(`match_questions where match_id = $1`, [match_id])).toBe(3);
    expect(await count(`match_players where match_id = $1`, [match_id])).toBe(2);
  });

  test("an unknown code raises invalid_code", async () => {
    const a = await makeUser(db, "alice");
    await expect(rpc(db, a, "join_friend_match", ["QQQQQQ"])).rejects.toThrow(/invalid_code/);
  });

  test("a code older than an hour raises invalid_code", async () => {
    const a = await makeUser(db, "alice");
    const b = await makeUser(db, "bob");
    const { match_id, code } = await rpc<{ match_id: string; code: string }>(db, a, "create_friend_match");
    await db.query(`update matches set created_at = now() - interval '61 minutes' where id = $1`, [match_id]);
    await expect(rpc(db, b, "join_friend_match", [code])).rejects.toThrow(/invalid_code/);
  });

  test("the host joining their own match gets the same id; it stays waiting with one player", async () => {
    const a = await makeUser(db, "alice");
    const { match_id, code } = await rpc<{ match_id: string; code: string }>(db, a, "create_friend_match");
    // Possible bug: nothing tells the host they can't play themselves; the call just returns the match.
    expect(await rpc(db, a, "join_friend_match", [code])).toBe(match_id);
    const m = await db.query<{ status: string }>(`select status from matches where id = $1`, [match_id]);
    expect(m.rows[0].status).toBe("waiting");
    expect(await count(`match_players where match_id = $1`, [match_id])).toBe(1);
  });
});
