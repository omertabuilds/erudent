import { beforeEach, describe, expect, test } from "vitest";
import { randomUUID } from "node:crypto";
import { asUser, createDb, makeUser, rpc, type Db } from "./harness";
import { makeProblem } from "./code-helpers";

// Algo Duel backend skeleton (T-67): off by default, approved problems only, code never runs in the
// database (submissions queue for a judge worker), score = tests passed then time, own rating.

let db: Db;

beforeEach(async () => {
  db = await createDb();
});

const enable = () => db.query(`update private.settings set enabled = true where key = 'algo_duel'`);

/** An approved, ranked problem (two hidden tests). */
async function approvedProblem(slug = "ranked-one") {
  const id = await makeProblem(db, slug);
  const who = randomUUID();
  await db.query(`insert into auth.users (id) values ($1)`, [who]);
  await db.query(`update code_problems set status = 'validated' where id = $1`, [id]);
  await db.query(`update code_problems set status = 'approved', approved_by = $2, pool = 'ranked' where id = $1`, [id, who]);
  return id;
}

/** Two players paired in the code queue, countdown skipped. */
async function duel() {
  const a = await makeUser(db, "alice");
  const b = await makeUser(db, "bobby");
  expect(await rpc(db, a, "join_code_queue")).toBeNull();
  const id = await rpc<string>(db, b, "join_code_queue");
  expect(id).toBeTruthy();
  await startedAgo(id, 60);
  return { a, b, id };
}

/** Move a duel's clock: started `sec` seconds ago, 20 minutes long. */
async function startedAgo(id: string, sec: number) {
  await db.query(
    `update code_duels set started_at = now() - make_interval(secs => $2),
                           ends_at = now() - make_interval(secs => $2) + interval '20 minutes' where id = $1`,
    [id, sec],
  );
}

/** Run a function as the judge worker (service_role). */
async function asJudge<T>(sql: string, params: unknown[] = []) {
  return db.transaction(async (tx) => {
    await tx.exec(`set local role service_role`);
    return (await tx.query<{ v: T }>(sql, params)).rows[0].v;
  });
}

type Job = { submission_id: string; source: string; tests: { args: unknown; expected: unknown }[] };
const claim = (n = 10) => asJudge<Job[]>(`select public.code_judge_claim($1) as v`, [n]);
const record = (sid: string, passed: number, total = 2, status = "judged") =>
  asJudge(`select public.code_judge_record($1, $2, $3, $4, '{}'::jsonb) as v`, [sid, status, passed, total]);

async function submit(uid: string, id: string, source = "def solve(a):\n    return sum(a)\n") {
  return rpc<{ status: string; submission_id?: string }>(db, uid, "submit_code", [id, source]);
}

/** Submit and have the judge record `passed` right away. */
async function judged(uid: string, id: string, passed: number, msAgo?: number) {
  const r = await submit(uid, id);
  expect(r.status).toBe("queued");
  if (msAgo !== undefined) {
    await db.query(`update code_submissions set ms_from_start = $2 where id = $1`, [r.submission_id, msAgo]);
  }
  await claim();
  await record(r.submission_id!, passed);
  return r.submission_id!;
}

const state = (uid: string, id: string) => rpc<Record<string, any>>(db, uid, "get_code_duel", [id]); // eslint-disable-line @typescript-eslint/no-explicit-any
const rating = async (uid: string) =>
  (await db.query<{ elo: number; matches_played: number }>(
    `select elo, matches_played from discipline_ratings where user_id = $1 and discipline = 'code'`,
    [uid],
  )).rows[0];

describe("algo duel switch", () => {
  test("is off by default: queue and submit refuse", async () => {
    await approvedProblem();
    const a = await makeUser(db, "alice");
    await expect(rpc(db, a, "join_code_queue")).rejects.toThrow(/algo_duel_disabled/);
  });

  test("ranked never picks a draft or practice problem", async () => {
    await enable();
    await makeProblem(db, "just-a-draft");
    const a = await makeUser(db, "alice");
    const b = await makeUser(db, "bobby");
    await rpc(db, a, "join_code_queue");
    await expect(rpc(db, b, "join_code_queue")).rejects.toThrow(/no_code_problems/);
  });

  test("turning it off again stops submissions", async () => {
    await enable();
    await approvedProblem();
    const { a, id } = await duel();
    await db.query(`update private.settings set enabled = false where key = 'algo_duel'`);
    await expect(submit(a, id)).rejects.toThrow(/algo_duel_disabled/);
  });
});

describe("algo duel", () => {
  beforeEach(async () => {
    await enable();
    await approvedProblem();
  });

  test("pairs two queued players on an approved problem, 20 minutes, separate code rating", async () => {
    const { a, id } = await duel();
    const d = await db.query<{ len: number; status: string }>(
      `select extract(epoch from ends_at - started_at)::int as len, status from code_duels where id = $1`,
      [id],
    );
    expect(d.rows[0]).toEqual({ len: 20 * 60, status: "active" });
    expect(await rating(a)).toEqual({ elo: 900, matches_played: 0 });
    // math rating untouched
    expect((await db.query(`select elo from profiles where id = $1`, [a])).rows[0]).toEqual({ elo: 900 });
  });

  test("a player sees the statement and examples only: no hidden tests, no reference", async () => {
    const { a, id } = await duel();
    const s = await state(a, id);
    expect(s.problem.examples).toEqual([{ args: [[1, 2]], expected: 3, explanation: null }]);
    const text = JSON.stringify(s);
    expect(text).not.toContain("reference");
    expect(text).not.toContain("[[5,5]]"); // a hidden test's args
    expect(s.tests_total).toBe(2);
  });

  test("the problem stays hidden during the countdown", async () => {
    const a = await makeUser(db, "alice");
    const b = await makeUser(db, "bobby");
    await rpc(db, a, "join_code_queue");
    const id = await rpc<string>(db, b, "join_code_queue");
    expect((await state(a, id)).problem).toBeNull();
    expect((await submit(a, id)).status).toBe("not_started");
  });

  test("only the two players can look at the duel", async () => {
    const { id } = await duel();
    const c = await makeUser(db, "carol");
    await expect(state(c, id)).rejects.toThrow(/not_in_duel/);
  });

  test("submissions queue for the judge; one waiting at a time", async () => {
    const { a, id } = await duel();
    expect((await submit(a, id)).status).toBe("queued");
    expect((await submit(a, id)).status).toBe("busy");
    const jobs = await claim();
    expect(jobs).toHaveLength(1);
    // the judge gets the hidden tests and nothing else of the problem
    expect(jobs[0].tests).toEqual([
      { ordinal: 2, args: [[]], expected: 0 },
      { ordinal: 3, args: [[5, 5]], expected: 10 },
    ]);
    expect(await claim()).toEqual([]); // already running
  });

  test("empty and oversized code is refused", async () => {
    const { a, id } = await duel();
    expect((await submit(a, id, "  \n ")).status).toBe("invalid_source");
    expect((await submit(a, id, "x".repeat(20001))).status).toBe("invalid_source");
  });

  test("more tests passed wins", async () => {
    const { a, b, id } = await duel();
    await judged(a, id, 1);
    await judged(b, id, 0);
    await startedAgo(id, 21 * 60);
    expect(await rpc(db, a, "finish_code_duel", [id])).toBe("finished");
    const s = await state(a, id);
    expect(s.me.result).toBe("win");
    expect(s.opponent.result).toBe("loss");
    expect((await rating(a)).elo).toBeGreaterThan(900);
    expect((await rating(b)).elo).toBeLessThan(900);
    expect((await rating(a)).matches_played).toBe(1);
  });

  test("same tests passed: the earlier submission wins", async () => {
    const { a, b, id } = await duel();
    await judged(a, id, 1, 90_000);
    await judged(b, id, 1, 30_000);
    await startedAgo(id, 21 * 60);
    await rpc(db, a, "finish_code_duel", [id]);
    expect((await state(b, id)).me.result).toBe("win");
  });

  test("a later submission with the same count doesn't move your time", async () => {
    const { a, id } = await duel();
    await judged(a, id, 1, 10_000);
    await judged(a, id, 1, 50_000);
    expect((await state(a, id)).me.best_ms).toBe(10_000);
  });

  test("passing every test ends the duel at once", async () => {
    const { a, b, id } = await duel();
    await judged(a, id, 2);
    const s = await state(b, id);
    expect(s.status).toBe("finished");
    expect(s.me.result).toBe("loss");
    const p = await db.query(`select attempts, solves from code_problems`);
    expect(p.rows[0]).toEqual({ attempts: 2, solves: 1 });
  });

  test("…unless the opponent's earlier submission is still being judged", async () => {
    const { a, b, id } = await duel();
    const early = await submit(b, id);
    await db.query(`update code_submissions set ms_from_start = 1000 where id = $1`, [early.submission_id]);
    await judged(a, id, 2); // claims both jobs, records only alice's
    expect((await state(a, id)).status).toBe("active");
    await record(early.submission_id!, 2);
    const s = await state(a, id);
    expect(s.status).toBe("finished");
    expect(s.me.result).toBe("loss");
  });

  test("time up with no submissions: void, no rating change", async () => {
    const { a, b, id } = await duel();
    await startedAgo(id, 21 * 60);
    expect(await rpc(db, a, "finish_code_duel", [id])).toBe("void");
    expect(await rating(a)).toEqual({ elo: 900, matches_played: 0 });
    expect(await rating(b)).toEqual({ elo: 900, matches_played: 0 });
  });

  test("time up waits for judging, but not past the 2-minute grace", async () => {
    const { a, id } = await duel();
    await submit(a, id);
    await startedAgo(id, 20 * 60 + 30);
    expect(await rpc(db, a, "finish_code_duel", [id])).toBe("active");
    expect((await submit(a, id)).status).toBe("time_up");
    await startedAgo(id, 23 * 60);
    expect(await rpc(db, a, "finish_code_duel", [id])).toBe("finished");
    const s = await db.query(`select status from code_submissions`);
    expect(s.rows[0]).toEqual({ status: "error" });
  });

  test("a judge error doesn't count and frees the player to submit again", async () => {
    const { a, id } = await duel();
    const r = await submit(a, id);
    await claim();
    await record(r.submission_id!, 0, 0, "error");
    expect((await state(a, id)).me.tests_passed).toBe(0);
    expect((await submit(a, id)).status).toBe("queued");
  });

  test("the judge must report the duel's real test count", async () => {
    const { a, id } = await duel();
    const r = await submit(a, id);
    await claim();
    await expect(record(r.submission_id!, 5, 5)).rejects.toThrow(/invalid_counts/);
  });

  test("rejoining the queue resumes an active duel", async () => {
    const { a, id } = await duel();
    expect(await rpc(db, a, "join_code_queue")).toBe(id);
  });

  test("players can't call the judge functions or read the tables", async () => {
    const { a, id } = await duel();
    await expect(rpc(db, a, "code_judge_claim", [5])).rejects.toThrow(/permission denied/);
    await expect(rpc(db, a, "code_judge_record", [id, "judged", 2, 2, "{}"])).rejects.toThrow(/permission denied/);
    for (const t of ["code_duels", "code_duel_players", "code_submissions", "code_queue"]) {
      await expect(asUser(db, a, `select * from public.${t}`)).rejects.toThrow(/permission denied/);
    }
    // ratings are public, like profiles
    expect(await asUser(db, null, `select elo from public.discipline_ratings`)).toHaveLength(2);
  });
});
