import { beforeAll, describe, expect, test } from "vitest";
import { asUser, createDb, makeUser, type Db } from "./harness";

// Algo Duel: algo_duel flag, code_judge_claim / code_judge_record, code discipline ratings apart from profiles elo.

const CLAIM = `select public.code_judge_claim($1::uuid, $2::uuid) as v`;
const RECORD = `select public.code_judge_record($1::uuid, $2::int, $3::int) as v`;

describe("algo duel", () => {
  let db: Db;
  let n = 0;
  const newUser = (elo = 900, played = 0) => makeUser(db, `algo${n++}`, elo, played);

  beforeAll(async () => {
    db = await createDb();
  }, 180_000);

  async function asServer<T>(sql: string, params: unknown[]): Promise<T> {
    return db.transaction(async (tx) => {
      await tx.exec(`set local role service_role`);
      const r = await tx.query<{ v: T }>(sql, params);
      return r.rows[0].v;
    });
  }

  const claim = (m: string, u: string) => asServer<string>(CLAIM, [m, u]);
  const record = (s: string, passed: number, total = 10) =>
    asServer<{ submission: string; match_finished: boolean }>(RECORD, [s, passed, total]);
  const setFlag = (on: boolean) => db.query(`update private.settings set enabled = $1 where key = 'algo_duel'`, [on]);

  async function newMatch(a: string, b: string) {
    const r = await db.query<{ id: string }>(
      `insert into algo_matches (player_a, player_b) values ($1, $2) returning id`,
      [a, b],
    );
    return r.rows[0].id;
  }

  const endMatch = (m: string) =>
    db.query(
      `update algo_matches set started_at = now() - interval '21 minutes', ends_at = now() - interval '1 minute'
        where id = $1`,
      [m],
    );

  const readMatch = async (m: string) =>
    (await db.query<{ status: string; winner: string | null }>(`select status, winner from algo_matches where id = $1`, [m]))
      .rows[0];

  type Sub = { user: string; minute: number; passed: number };
  async function play(m: string, subs: Sub[]) {
    const ids: string[] = [];
    for (const s of subs) ids.push(await claim(m, s.user));
    await endMatch(m);
    for (let i = 0; i < subs.length; i++) {
      await db.query(
        `update algo_submissions
            set submitted_at = (select started_at from algo_matches where id = $2) + make_interval(mins => $3)
          where id = $1`,
        [ids[i], m, subs[i].minute],
      );
    }
    const results = [];
    for (let i = 0; i < subs.length; i++) results.push(await record(ids[i], subs[i].passed));
    return { match: await readMatch(m), results };
  }

  const ratings = async (uid: string) =>
    (
      await db.query<{ discipline: string; rating: number; games: number }>(
        `select discipline, rating, games from discipline_ratings where user_id = $1 order by discipline`,
        [uid],
      )
    ).rows;

  test("algo_duel is off by default and both RPCs raise algo_duel_disabled", async () => {
    const s = await db.query(`select enabled from private.settings where key = 'algo_duel'`);
    expect(s.rows).toEqual([{ enabled: false }]);

    const a = await newUser();
    const b = await newUser();
    const m = await newMatch(a, b);
    await expect(claim(m, a)).rejects.toThrow(/algo_duel_disabled/);

    await setFlag(true);
    const sub = await claim(m, a);
    await setFlag(false);
    await expect(record(sub, 5)).rejects.toThrow(/algo_duel_disabled/);
    const row = await db.query(`select tests_passed, judged_at from algo_submissions where id = $1`, [sub]);
    expect(row.rows).toEqual([{ tests_passed: null, judged_at: null }]);
  });

  test("scoring: more tests passed wins, then the earlier time reaching the best, else a draw", async () => {
    await setFlag(true);

    const a = await newUser();
    const b = await newUser();
    const more = await play(await newMatch(a, b), [
      { user: a, minute: 1, passed: 3 },
      { user: b, minute: 15, passed: 7 },
    ]);
    expect(more.match).toEqual({ status: "finished", winner: b });
    expect(more.results.map((r) => r.match_finished)).toEqual([false, true]);

    const c = await newUser();
    const d = await newUser();
    const earlier = await play(await newMatch(c, d), [
      { user: c, minute: 2, passed: 6 },
      { user: d, minute: 4, passed: 6 },
      { user: c, minute: 9, passed: 2 },
      { user: d, minute: 1, passed: 3 },
    ]);
    expect(earlier.match).toEqual({ status: "finished", winner: c });

    const e = await newUser();
    const f = await newUser();
    const draw = await play(await newMatch(e, f), [
      { user: e, minute: 5, passed: 5 },
      { user: f, minute: 5, passed: 5 },
    ]);
    expect(draw.match).toEqual({ status: "finished", winner: null });

    const g = await newUser();
    const h = await newUser();
    const zero = await play(await newMatch(g, h), [
      { user: g, minute: 1, passed: 0 },
      { user: h, minute: 9, passed: 0 },
    ]);
    expect(zero.match).toEqual({ status: "finished", winner: null });
  });

  test("only discipline_ratings('code') changes; profiles elo and matches_played stay put", async () => {
    await setFlag(true);
    const a = await newUser(1300, 20);
    const b = await newUser(1000, 5);
    const done = await play(await newMatch(a, b), [
      { user: a, minute: 3, passed: 2 },
      { user: b, minute: 6, passed: 8 },
    ]);
    expect(done.match).toEqual({ status: "finished", winner: b });

    const p = await db.query(`select elo, matches_played from profiles where id = any($1::uuid[]) order by elo desc`, [
      [a, b],
    ]);
    expect(p.rows).toEqual([
      { elo: 1300, matches_played: 20 },
      { elo: 1000, matches_played: 5 },
    ]);
    // Equal 900 starts, K = 32: winner +16, loser -16.
    expect(await ratings(a)).toEqual([{ discipline: "code", rating: 884, games: 1 }]);
    expect(await ratings(b)).toEqual([{ discipline: "code", rating: 916, games: 1 }]);
  });

  test("authenticated and anon callers are refused and nothing is written", async () => {
    await setFlag(true);
    const a = await newUser();
    const b = await newUser();
    const m = await newMatch(a, b);
    for (const uid of [a, null]) {
      await expect(asUser(db, uid, CLAIM, [m, a])).rejects.toThrow(/permission denied/);
    }
    const none = await db.query(`select count(*)::int as c from algo_submissions where match_id = $1`, [m]);
    expect(none.rows).toEqual([{ c: 0 }]);

    const sub = await claim(m, a);
    for (const uid of [a, null]) {
      await expect(asUser(db, uid, RECORD, [sub, 10, 10])).rejects.toThrow(/permission denied/);
    }
    const subs = await db.query(`select tests_passed, judged_at from algo_submissions where match_id = $1`, [m]);
    expect(subs.rows).toEqual([{ tests_passed: null, judged_at: null }]);
  });
});
