import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { answerFor, createDb, makeUser, rpc, seedQuestions, startedAgo, type Db } from "../db/harness";

// Ghost search runs before the global queue lock, is capped, and skips runs with no answers.

let db: Db;

beforeEach(async () => {
  db = await createDb();
  await seedQuestions(db);
}, 180_000);

const count = async (sql: string, params: unknown[] = []) =>
  (await db.query<{ n: number }>(`select count(*)::int n from ${sql}`, params)).rows[0].n;

/** A finished ranked duel: alice (900) answers all three slots, bob (1100) answers the first `bobAnswers`. */
async function recordedDuel(bobAnswers: number) {
  const a = await makeUser(db, "alice", 900);
  const b = await makeUser(db, "bob", 1100);
  expect(await rpc(db, a, "join_queue")).toBeNull();
  const mid = await rpc<string>(db, b, "join_queue");
  expect(mid).toBeTruthy();
  await startedAgo(db, mid, 60);
  const slots = ["A", "B", "C"];
  for (const slot of slots) {
    await rpc(db, a, "submit_answer", [mid, slot, await answerFor(db, mid, slot)]);
  }
  for (const slot of slots.slice(0, bobAnswers)) {
    const ans = await answerFor(db, mid, slot);
    await rpc(db, b, "submit_answer", [mid, slot, String(Number(ans) + 1)]);
  }
  await startedAgo(db, mid, 400);
  await rpc(db, a, "finish_match", [mid]);
  const st = await db.query<{ status: string }>(`select status from matches where id = $1`, [mid]);
  expect(st.rows[0].status).toBe("finished");
  return { a, b, mid };
}

/** A player who has been in the queue for 31 s and is still polling. */
async function waiting(name: string, elo: number) {
  const u = await makeUser(db, name, elo);
  await db.query(
    `insert into queue (user_id, elo, joined_at, last_poll) values ($1, $2, now() - interval '31 seconds', now())`,
    [u, elo],
  );
  return u;
}

const matchOf = async (mid: string) =>
  (
    await db.query<{ mode: string; ghost_user_id: string | null; source_match_id: string | null }>(
      `select mode, ghost_user_id, source_match_id from matches where id = $1`,
      [mid],
    )
  ).rows[0];

describe("ghost eligibility", () => {
  test("a ranked run with zero answers is never picked as a ghost", async () => {
    const { b } = await recordedDuel(0);
    const carl = await waiting("carl", 1450); // only bob (350 away) is inside 400; alice is 550 away
    expect(await rpc(db, carl, "join_queue")).toBeNull();
    expect(await count(`queue where user_id = $1`, [carl])).toBe(1);
    expect(await count(`matches where ghost_user_id = $1`, [b])).toBe(0);
  });

  test("a ranked run with exactly one answer can be a ghost", async () => {
    const { b, mid } = await recordedDuel(1);
    const carl = await waiting("carl", 1450);
    const got = await rpc<string>(db, carl, "join_queue");
    expect(got).toBeTruthy();
    expect(await matchOf(got)).toEqual({ mode: "async", ghost_user_id: b, source_match_id: mid });
    expect(await count(`queue where user_id = $1`, [carl])).toBe(0);
  });

  test("the ghost fallback stays inside the 400 Elo band", async () => {
    const { b } = await recordedDuel(3);
    const carl = await waiting("carl", 1550); // bob 450 away, alice 650 away
    expect(await rpc(db, carl, "join_queue")).toBeNull();
    expect(await count(`queue where user_id = $1`, [carl])).toBe(1);
    expect(await count(`matches where ghost_user_id is not null`)).toBe(0);

    // carl leaves the queue so dana can't be paired live with him.
    await db.query(`delete from queue where user_id = $1`, [carl]);

    const dana = await waiting("dana", 1480); // bob 380 away
    const got = await rpc<string>(db, dana, "join_queue");
    expect(got).toBeTruthy();
    expect(await matchOf(got)).toMatchObject({ mode: "async", ghost_user_id: b });
  });
});

describe("concurrency", () => {
  test("two simultaneous join_queue calls that can pair produce one ranked match, no ghost", async () => {
    await recordedDuel(3);
    const x = await waiting("carl", 1000);
    const y = await waiting("dana", 1000);
    const [mx, my] = await Promise.all([rpc<string>(db, x, "join_queue"), rpc<string>(db, y, "join_queue")]);
    expect(mx).toBeTruthy();
    expect(mx).toBe(my);
    expect((await matchOf(mx)).mode).toBe("ranked");
    expect(await count(`queue`)).toBe(0);
    expect(await count(`match_players where user_id = $1`, [x])).toBe(1);
    expect(await count(`match_players where user_id = $1`, [y])).toBe(1);
  });

  test("two players who can't pair each get exactly one async match", async () => {
    await recordedDuel(3);
    const x = await waiting("carl", 800);
    const y = await waiting("dana", 1400); // 600 apart: no live pairing
    const [mx, my] = await Promise.all([rpc<string>(db, x, "join_queue"), rpc<string>(db, y, "join_queue")]);
    expect(mx).toBeTruthy();
    expect(my).toBeTruthy();
    expect(mx).not.toBe(my);
    expect((await matchOf(mx)).mode).toBe("async");
    expect((await matchOf(my)).mode).toBe("async");
    expect(await count(`queue`)).toBe(0);
    expect(await count(`match_players where user_id = $1 and not is_ghost`, [x])).toBe(1);
    expect(await count(`match_players where user_id = $1 and not is_ghost`, [y])).toBe(1);
  });
});

describe("structure", () => {
  test("join_queue looks for a ghost before taking the global queue lock, after the ban check", async () => {
    const fn = await db.query<{ n: number }>(
      `select count(*)::int n from pg_proc where proname = 'find_ghost_source' and pronamespace = 'private'::regnamespace`,
    );
    expect(fn.rows[0].n, "private.find_ghost_source exists").toBe(1);
    const src = (
      await db.query<{ s: string }>(
        `select prosrc as s from pg_proc where proname = 'join_queue' and pronamespace = 'public'::regnamespace`,
      )
    ).rows[0].s;
    const ban = src.indexOf("assert_not_banned");
    const ghost = src.indexOf("find_ghost_source");
    const lock = src.indexOf("pg_advisory_xact_lock");
    expect(ban).toBeGreaterThan(-1);
    expect(ghost).toBeGreaterThan(ban);
    expect(lock).toBeGreaterThan(ghost);
  });

  test("an index on match_players covers elo_before", async () => {
    const r = await db.query<{ n: number }>(
      `select count(*)::int n from pg_indexes where schemaname = 'public' and tablename = 'match_players' and indexdef ilike '%elo_before%'`,
    );
    expect(r.rows[0].n).toBeGreaterThanOrEqual(1);
  });

  test("banned players are still refused and grants are unchanged", async () => {
    const u = await makeUser(db, "carl");
    await db.query(
      `insert into bans (user_id, starts_at, ends_at, flag_count) values ($1, now() - interval '1 minute', null, 9)`,
      [u],
    );
    await expect(rpc(db, u, "join_queue")).rejects.toThrow(/banned/);
    expect(await count(`queue where user_id = $1`, [u])).toBe(0);
    const g = await db.query<{ anon: boolean; authd: boolean; ghost: boolean }>(
      `select has_function_privilege('anon', 'public.join_queue()', 'execute') as anon,
              has_function_privilege('authenticated', 'public.join_queue()', 'execute') as authd,
              exists (select 1 from pg_proc p where p.pronamespace = 'private'::regnamespace and p.proname = 'find_ghost_source'
                        and has_function_privilege('authenticated', p.oid, 'execute')) as ghost`,
    );
    expect(g.rows[0]).toEqual({ anon: false, authd: true, ghost: false });
  });
});

describe("db tests", () => {
  test("tests/db/ghost_search.test.ts exists and covers the rules", () => {
    const file = join(__dirname, "../db/ghost_search.test.ts");
    expect(existsSync(file)).toBe(true);
    const src = readFileSync(file, "utf8");
    expect(src).toMatch(/join_queue/);
    expect(src).toMatch(/Promise\.all/);
  });
});
