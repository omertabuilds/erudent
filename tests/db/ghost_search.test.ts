import { beforeEach, describe, expect, test } from "vitest";
import { answerFor, createDb, makeUser, rpc, seedQuestions, startedAgo, type Db } from "./harness";

// Ghost search (20261209230000_ghost_search.sql): join_queue picks a ghost source before the global
// queue lock, the scan is capped at 200 nearest candidates, and runs with zero answers are never ghosts.
// Live pairing still wins over the ghost fallback.

let db: Db;

beforeEach(async () => {
  db = await createDb();
  await seedQuestions(db);
}, 180_000);

const count = async (sql: string, params: unknown[] = []) =>
  (await db.query<{ n: number }>(`select count(*)::int n from ${sql}`, params)).rows[0].n;

/** A finished ranked duel. Each player answers the first N slots (wrong for the second player). */
async function recordedDuel(aElo: number, bElo: number, aAnswers: number, bAnswers: number, names = ["alice", "bob"]) {
  const a = await makeUser(db, names[0], aElo);
  const b = await makeUser(db, names[1], bElo);
  expect(await rpc(db, a, "join_queue")).toBeNull();
  // make sure the pair is formed whatever the gap
  await db.query(`update queue set joined_at = now() - interval '20 seconds' where user_id = $1`, [a]);
  const mid = await rpc<string>(db, b, "join_queue");
  expect(mid).toBeTruthy();
  await startedAgo(db, mid, 60);
  const slots = ["A", "B", "C"];
  for (const slot of slots.slice(0, aAnswers)) {
    await rpc(db, a, "submit_answer", [mid, slot, await answerFor(db, mid, slot)]);
  }
  for (const slot of slots.slice(0, bAnswers)) {
    const ans = await answerFor(db, mid, slot);
    await rpc(db, b, "submit_answer", [mid, slot, String(Number(ans) + 1)]);
  }
  await startedAgo(db, mid, 400);
  await rpc(db, a, "finish_match", [mid]);
  const st = await db.query<{ status: string }>(`select status from matches where id = $1`, [mid]);
  expect(st.rows[0].status).toBe("finished");
  return { a, b, mid };
}

/** A player who has been queued for 31 s and is still polling. */
async function waiting(name: string, elo: number) {
  const u = await makeUser(db, name, elo);
  await db.query(
    `insert into queue (user_id, elo, joined_at, last_poll) values ($1, $2, now() - interval '31 seconds', now())`,
    [u, elo],
  );
  return u;
}

const ghostOf = async (mid: string) =>
  (
    await db.query<{ mode: string; ghost_user_id: string | null; source_match_id: string | null }>(
      `select mode, ghost_user_id, source_match_id from matches where id = $1`,
      [mid],
    )
  ).rows[0];

const findSource = async (uid: string, elo: number) =>
  (
    await db.query<{ match_id: string; user_id: string; elo_before: number }>(
      `select * from private.find_ghost_source($1, $2)`,
      [uid, elo],
    )
  ).rows;

/** Copy a finished match `n` times for `user` at `elo`, with or without a submission for that user. */
async function cloneRuns(src: string, user: string, elo: number, n: number, answered: boolean, finishedAgo: string) {
  await db.query(
    `with made as (
       insert into matches (mode, status, avg_elo, started_at, ends_at, finished_at)
       select 'ranked', 'finished', $3, now() - interval '1 hour', now() - interval '55 minutes', now() - $5::interval
         from generate_series(1, $4)
       returning id
     ), mp as (
       insert into match_players (match_id, user_id, elo_before) select id, $2, $3 from made returning match_id
     ), mq as (
       insert into match_questions (match_id, slot, question_id, points)
       select made.id, q.slot, q.question_id, q.points from made cross join match_questions q where q.match_id = $1
       returning match_id
     )
     insert into submissions (match_id, user_id, slot, answer, correct, ms_from_start)
     select id, $2, 'A', '0', false, 1000 from made where $6`,
    [src, user, elo, n, finishedAgo, answered],
  );
}

describe("eligibility", () => {
  test("a ranked run where that player gave zero answers is never a ghost", async () => {
    const { b } = await recordedDuel(900, 1100, 3, 0);
    const carl = await waiting("carl", 1450); // only bob is within 400
    expect(await rpc(db, carl, "join_queue")).toBeNull();
    expect(await count(`queue where user_id = $1`, [carl])).toBe(1);
    expect(await count(`matches where ghost_user_id = $1`, [b])).toBe(0);
  });

  test("an async run with zero answers is never a ghost", async () => {
    const { b } = await recordedDuel(900, 1100, 3, 1);
    const carl = await waiting("carl", 1450);
    const g = await rpc<string>(db, carl, "join_queue");
    expect((await ghostOf(g)).ghost_user_id).toBe(b);
    // carl never answers; his async run finishes with zero submissions
    await startedAgo(db, g, 400);
    await rpc(db, carl, "finish_match", [g]);
    await db.query(`update matches set status = 'finished', finished_at = coalesce(finished_at, now()) where id = $1`, [g]);
    expect(await count(`submissions where match_id = $1`, [g])).toBe(0);

    // dana sits right on carl's Elo: carl's empty run is nearest but must be skipped for bob's.
    const dana = await waiting("dana", 1450);
    const got = await rpc<string>(db, dana, "join_queue");
    expect(got).toBeTruthy();
    expect((await ghostOf(got)).ghost_user_id).toBe(b);
  });

  test("a ranked run with exactly one answer is eligible", async () => {
    const { b, mid } = await recordedDuel(900, 1100, 3, 1);
    const carl = await waiting("carl", 1450);
    const got = await rpc<string>(db, carl, "join_queue");
    expect(await ghostOf(got)).toEqual({ mode: "async", ghost_user_id: b, source_match_id: mid });
    expect(await count(`queue where user_id = $1`, [carl])).toBe(0);
    const players = await db.query<{ user_id: string; is_ghost: boolean }>(
      `select user_id, is_ghost from match_players where match_id = $1`,
      [got],
    );
    expect(players.rows.find((p) => p.user_id === carl)?.is_ghost).toBe(false);
    expect(players.rows.find((p) => p.user_id === b)?.is_ghost).toBe(true);
    expect(await count(`match_questions where match_id = $1`, [got])).toBe(3);
  });

  test("the 400 Elo band is respected", async () => {
    const { b } = await recordedDuel(900, 1100, 3, 3);
    const carl = await waiting("carl", 1550); // bob 450 away
    expect(await rpc(db, carl, "join_queue")).toBeNull();
    expect(await count(`matches where ghost_user_id is not null`)).toBe(0);
    await db.query(`delete from queue where user_id = $1`, [carl]);

    const dana = await waiting("dana", 1500); // bob exactly 400 away
    const got = await rpc<string>(db, dana, "join_queue");
    expect((await ghostOf(got)).ghost_user_id).toBe(b);
  });

  test("an empty pool raises nothing and the player stays queued", async () => {
    const carl = await waiting("carl", 1000);
    expect(await rpc(db, carl, "join_queue")).toBeNull();
    expect(await rpc(db, carl, "join_queue")).toBeNull();
    expect(await count(`queue where user_id = $1`, [carl])).toBe(1);
    expect(await count(`matches`)).toBe(0);
  });

  test("a candidate whose questions the player has seen is skipped", async () => {
    const { a, b, mid } = await recordedDuel(1000, 1200, 3, 3);
    const carl = await waiting("carl", 1000); // alice is nearest
    await db.query(
      `insert into seen_questions (user_id, question_id)
       select $1, question_id from match_questions where match_id = $2 on conflict do nothing`,
      [carl, mid],
    );
    expect(await rpc(db, carl, "join_queue")).toBeNull();
    expect(await count(`matches where ghost_user_id in ($1, $2)`, [a, b])).toBe(0);

    // another run, further away, on questions carl hasn't seen: it is picked instead
    const other = await makeUser(db, "other", 1300);
    const run = (
      await db.query<{ id: string }>(
        `insert into matches (mode, status, avg_elo, started_at, ends_at, finished_at)
         values ('ranked', 'finished', 1300, now() - interval '1 hour', now() - interval '55 minutes', now() - interval '50 minutes')
         returning id`,
      )
    ).rows[0].id;
    await db.query(`insert into match_players (match_id, user_id, elo_before) values ($1, $2, 1300)`, [run, other]);
    await db.query(
      `insert into match_questions (match_id, slot, question_id, points)
       select $1, (array['A','B','C'])[row_number() over (order by q.id)], q.id, 1
         from (select id from questions
                where pool = 'ranked' and active
                  and id not in (select question_id from seen_questions where user_id = $2)
                order by id limit 3) q`,
      [run, carl],
    );
    await db.query(
      `insert into submissions (match_id, user_id, slot, answer, correct, ms_from_start) values ($1, $2, 'A', '0', false, 1000)`,
      [run, other],
    );
    const src = await findSource(carl, 1000);
    expect(src).toEqual([{ match_id: run, user_id: other, elo_before: 1300 }]);
  });

  test("ties on Elo pick the most recently finished run", async () => {
    const { a, mid } = await recordedDuel(900, 1100, 3, 3);
    const carl = await waiting("carl", 900);
    await cloneRuns(mid, a, 900, 1, true, "10 days");
    await cloneRuns(mid, a, 900, 1, true, "1 second");
    const newest = (
      await db.query<{ id: string }>(`select id from matches where finished_at > now() - interval '5 seconds' and mode = 'ranked' and status = 'finished' order by finished_at desc limit 1`)
    ).rows[0].id;
    const got = await rpc<string>(db, carl, "join_queue");
    expect((await ghostOf(got)).source_match_id).toBe(newest);
  });

  test("a pool larger than the cap still finds the nearest eligible run", async () => {
    const { a, mid } = await recordedDuel(900, 1100, 3, 3);
    const filler = await makeUser(db, "filler", 1000);
    // 210 runs right on carl's Elo with no answers: filtered before the cap
    await cloneRuns(mid, filler, 1000, 210, false, "1 minute");
    // 210 answered runs further away than alice's
    await cloneRuns(mid, filler, 1300, 210, true, "1 minute");
    const carl = await waiting("carl", 1000);
    const src = await findSource(carl, 1000);
    expect(src).toHaveLength(1);
    expect(src[0].user_id).toBe(a); // alice at 900, 100 away; the nearest answered run
    const got = await rpc<string>(db, carl, "join_queue");
    expect((await ghostOf(got)).ghost_user_id).toBe(a);
  });
});

describe("concurrency", () => {
  test("Promise.all of two join_queue calls for a pairable couple gives one ranked match", async () => {
    await recordedDuel(900, 1100, 3, 3);
    const x = await waiting("carl", 1000);
    const y = await waiting("dana", 1000);
    const [mx, my] = await Promise.all([rpc<string>(db, x, "join_queue"), rpc<string>(db, y, "join_queue")]);
    expect(mx).toBeTruthy();
    expect(mx).toBe(my);
    expect((await ghostOf(mx)).mode).toBe("ranked");
    expect(await count(`queue`)).toBe(0);
    expect(await count(`match_players where user_id in ($1, $2)`, [x, y])).toBe(2);
  });

  test("Promise.all of two unpairable players gives each exactly one async match", async () => {
    await recordedDuel(900, 1100, 3, 3);
    const x = await waiting("carl", 800);
    const y = await waiting("dana", 1400);
    const [mx, my] = await Promise.all([rpc<string>(db, x, "join_queue"), rpc<string>(db, y, "join_queue")]);
    expect(mx).toBeTruthy();
    expect(my).toBeTruthy();
    expect(mx).not.toBe(my);
    expect((await ghostOf(mx)).mode).toBe("async");
    expect((await ghostOf(my)).mode).toBe("async");
    expect(await count(`queue`)).toBe(0);
    expect(await count(`match_players where user_id = $1 and not is_ghost`, [x])).toBe(1);
    expect(await count(`match_players where user_id = $1 and not is_ghost`, [y])).toBe(1);
  });

  test("the same user calling twice at once gets one match", async () => {
    await recordedDuel(900, 1100, 3, 3);
    const x = await waiting("carl", 1000);
    const [m1, m2] = await Promise.all([rpc<string>(db, x, "join_queue"), rpc<string>(db, x, "join_queue")]);
    expect(m1).toBeTruthy();
    expect(m1).toBe(m2);
    expect(await count(`match_players where user_id = $1 and not is_ghost`, [x])).toBe(1);
    expect(await count(`queue`)).toBe(0);
  });
});

describe("bans and grants", () => {
  test("banned users are still refused and leave no queue row", async () => {
    await recordedDuel(900, 1100, 3, 3);
    const u = await waiting("carl", 1000);
    await db.query(
      `insert into bans (user_id, starts_at, ends_at, flag_count) values ($1, now() - interval '1 minute', null, 9)`,
      [u],
    );
    await expect(rpc(db, u, "join_queue")).rejects.toThrow(/banned/);
    expect(await count(`match_players where user_id = $1`, [u])).toBe(0);
  });

  test("the private helpers are not callable by clients", async () => {
    const r = await db.query<{ n: number }>(
      `select count(*)::int n from pg_proc p
        where p.pronamespace = 'private'::regnamespace
          and p.proname in ('find_ghost_source', 'start_async_match', 'create_async_match')
          and (has_function_privilege('authenticated', p.oid, 'execute')
               or has_function_privilege('anon', p.oid, 'execute'))`,
    );
    expect(r.rows[0].n).toBe(0);
  });
});
