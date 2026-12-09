import { beforeEach, describe, expect, test } from "vitest";
import { answerFor, createDb, makeUser, rpc, seedQuestions, startedAgo, type Db } from "./harness";

// Elo updates in private.finish_match (current version: 20261120130000_void_in_finish_match.sql).

let db: Db;

beforeEach(async () => {
  db = await createDb();
  await seedQuestions(db);
}, 180_000);

type Profile = { elo: number; matches_played: number; wins: number; losses: number; draws: number };
type Player = { user_id: string; is_ghost: boolean; result: string | null; elo_before: number; elo_after: number | null };

const profile = async (uid: string) =>
  (await db.query<Profile>(`select elo, matches_played, wins, losses, draws from profiles where id = $1`, [uid])).rows[0];
const players = async (mid: string) =>
  (await db.query<Player>(`select user_id, is_ghost, result, elo_before, elo_after from match_players where match_id = $1`, [mid])).rows;
const player = async (mid: string, uid: string) => (await players(mid)).find((p) => p.user_id === uid)!;
const matchRow = async (mid: string) =>
  (await db.query<{ status: string; forfeited_by: string | null }>(`select status, forfeited_by from matches where id = $1`, [mid])).rows[0];
const finish = (mid: string, forfeit: string | null = null) => db.query(`select private.finish_match($1, $2)`, [mid, forfeit]);

async function rankedMatch(eloA = 900, eloB = 900, playedA = 0, playedB = 0) {
  const a = await makeUser(db, "alice", eloA, playedA);
  const b = await makeUser(db, "bob", eloB, playedB);
  expect(await rpc(db, a, "join_queue")).toBeNull();
  const mid = await rpc<string>(db, b, "join_queue");
  expect(mid).toBeTruthy();
  await startedAgo(db, mid, 60);
  return { a, b, mid };
}

async function answerAll(uid: string, mid: string, right: boolean) {
  for (const slot of ["A", "B", "C"]) {
    const ans = await answerFor(db, mid, slot);
    await rpc(db, uid, "submit_answer", [mid, slot, right ? ans : String(Number(ans) + 1)]);
  }
}

/** Alice answers everything right, Bob everything wrong: Alice wins. */
async function aliceBeatsBob(mid: string, a: string, b: string) {
  await answerAll(a, mid, true);
  await answerAll(b, mid, false);
  await finish(mid);
}

describe("finish_match Elo", () => {
  test("win and loss at 900 vs 900 during placement (K = 80): 940 and 860", async () => {
    const { a, b, mid } = await rankedMatch();
    await aliceBeatsBob(mid, a, b);
    expect(await matchRow(mid)).toMatchObject({ status: "finished", forfeited_by: null });
    expect(await profile(a)).toEqual({ elo: 940, matches_played: 1, wins: 1, losses: 0, draws: 0 });
    expect(await profile(b)).toEqual({ elo: 860, matches_played: 1, wins: 0, losses: 1, draws: 0 });
    expect(await player(mid, a)).toMatchObject({ result: "win", elo_before: 900, elo_after: 940 });
    expect(await player(mid, b)).toMatchObject({ result: "loss", elo_before: 900, elo_after: 860 });
  });

  test("K = 20 after placement: 910 and 890", async () => {
    // The work order said 920/880, but K = 20 at equal Elo is ±10; the SQL gives 910/890.
    const { a, b, mid } = await rankedMatch(900, 900, 10, 10);
    await aliceBeatsBob(mid, a, b);
    expect((await profile(a)).elo).toBe(910);
    expect((await profile(b)).elo).toBe(890);
    expect((await profile(a)).matches_played).toBe(11);
  });

  test("mixed K: the placement player uses 80, the veteran 20", async () => {
    const { a, b, mid } = await rankedMatch(900, 900, 0, 12);
    await aliceBeatsBob(mid, a, b);
    expect((await profile(a)).elo).toBe(940);
    expect((await profile(b)).elo).toBe(890);
  });

  test("a draw with uneven Elo (1000 vs 800, K = 80) gives 979 and 821, and counts as a draw", async () => {
    const { a, b, mid } = await rankedMatch(1000, 800);
    await answerAll(a, mid, false);
    await answerAll(b, mid, false);
    await finish(mid);
    expect(await profile(a)).toEqual({ elo: 979, matches_played: 1, wins: 0, losses: 0, draws: 1 });
    expect(await profile(b)).toEqual({ elo: 821, matches_played: 1, wins: 0, losses: 0, draws: 1 });
    expect((await player(mid, a)).result).toBe("draw");
    expect((await player(mid, b)).result).toBe("draw");
  });

  test("Elo never drops below 100: 120 vs 120 loser goes to 100, winner to 160", async () => {
    const { a, b, mid } = await rankedMatch(120, 120);
    await aliceBeatsBob(mid, a, b);
    expect((await profile(b)).elo).toBe(100);
    expect((await player(mid, b)).elo_after).toBe(100);
    expect((await profile(a)).elo).toBe(160);
  });

  test("equal scores: the faster correct answers win the tiebreak", async () => {
    const { a, b, mid } = await rankedMatch();
    await answerAll(a, mid, true);
    await answerAll(b, mid, true);
    await db.query(`update submissions set ms_from_start = case when user_id = $2 then 1000 else 2000 end where match_id = $1`, [mid, a]);
    await finish(mid);
    expect((await player(mid, a)).result).toBe("win");
    expect((await profile(a)).elo).toBe(940);
    expect((await profile(b)).elo).toBe(860);
  });

  test("async ghost match: only the live player moves, expected score uses the ghost's elo_before", async () => {
    const { a, b, mid } = await rankedMatch();
    await aliceBeatsBob(mid, a, b);
    const aliceProfile = await profile(a);
    const bobProfile = await profile(b);

    const carl = await makeUser(db, "carl", 1000);
    expect(await rpc(db, carl, "join_queue")).toBeNull();
    await db.query(`update queue set joined_at = now() - interval '31 seconds' where user_id = $1`, [carl]);
    const amid = await rpc<string>(db, carl, "join_queue");
    expect(amid).toBeTruthy();
    await startedAgo(db, amid, 120);

    const ghost = (await players(amid)).find((p) => p.is_ghost)!;
    const ghostProfileBefore = await profile(ghost.user_id);
    await answerAll(carl, amid, true);
    await finish(amid);

    const exp = 1 / (1 + Math.pow(10, (ghost.elo_before - 1000) / 400));
    const ghostRow = await player(amid, ghost.user_id);
    const carlRow = await player(amid, carl);
    const s = carlRow.result === "win" ? 1 : carlRow.result === "draw" ? 0.5 : 0;
    expect(carlRow.elo_after).toBe(Math.max(100, Math.round(1000 + 80 * (s - exp))));
    expect(await profile(carl)).toMatchObject({ elo: carlRow.elo_after, matches_played: 1 });
    expect(ghostRow.elo_after).toBeNull();
    expect(await profile(ghost.user_id)).toEqual(ghostProfileBefore);
    expect(await profile(a)).toEqual(aliceProfile);
    expect(await profile(b)).toEqual(bobProfile);
  });

  test("void: a ranked match that times out with no answers changes nothing", async () => {
    const { a, b, mid } = await rankedMatch(1000, 800, 3, 12);
    await startedAgo(db, mid, 6 * 60);
    await finish(mid);
    expect((await matchRow(mid)).status).toBe("void");
    for (const [uid, elo, played] of [[a, 1000, 3], [b, 800, 12]] as const) {
      const row = await player(mid, uid);
      expect(row.result).toBeNull();
      expect(row.elo_after).toBe(elo);
      expect(await profile(uid)).toEqual({ elo, matches_played: played, wins: 0, losses: 0, draws: 0 });
    }
  });

  test("forfeit with no answers is still scored: the forfeiter loses 900 to 860, forfeited_by is set", async () => {
    const { a, b, mid } = await rankedMatch();
    await finish(mid, a);
    expect(await matchRow(mid)).toEqual({ status: "finished", forfeited_by: a });
    expect(await player(mid, a)).toMatchObject({ result: "loss", elo_after: 860 });
    expect(await player(mid, b)).toMatchObject({ result: "win", elo_after: 940 });
    expect((await profile(a)).losses).toBe(1);
    expect((await profile(b)).wins).toBe(1);
  });

  test("friend match is unrated: elo_after = elo_before, profiles unchanged", async () => {
    const a = await makeUser(db, "alice", 1000, 3);
    const b = await makeUser(db, "bob", 800, 3);
    const { match_id, code } = await rpc<{ match_id: string; code: string }>(db, a, "create_friend_match");
    await rpc(db, b, "join_friend_match", [code]);
    await startedAgo(db, match_id, 60);
    await answerAll(a, match_id, true);
    await answerAll(b, match_id, false);
    await finish(match_id);
    expect(await player(match_id, a)).toMatchObject({ result: "win", elo_before: 1000, elo_after: 1000 });
    expect(await player(match_id, b)).toMatchObject({ result: "loss", elo_before: 800, elo_after: 800 });
    expect(await profile(a)).toEqual({ elo: 1000, matches_played: 3, wins: 0, losses: 0, draws: 0 });
    expect(await profile(b)).toEqual({ elo: 800, matches_played: 3, wins: 0, losses: 0, draws: 0 });
  });

  test("idempotent: a second finish_match and the public RPC change nothing", async () => {
    const { a, b, mid } = await rankedMatch();
    await aliceBeatsBob(mid, a, b);
    const before = [await profile(a), await profile(b), await players(mid)];
    await finish(mid);
    await finish(mid, a);
    await rpc(db, a, "finish_match", [mid]);
    await rpc(db, b, "finish_match", [mid]);
    expect([await profile(a), await profile(b), await players(mid)]).toEqual(before);
    expect(await matchRow(mid)).toEqual({ status: "finished", forfeited_by: null });
  });
});
