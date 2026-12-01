import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import { DEFAULT_SPRINT_SETTINGS } from "@/lib/sprint";
import { asUser, createDb, makeUser, type Db } from "../db/harness";

// Server-only Sprint RPCs: start a run, and save its result.

const ROOT = join(__dirname, "../..");
const NOBODY = "00000000-0000-4000-8000-000000000000";
const SETTINGS = JSON.stringify(DEFAULT_SPRINT_SETTINGS);

const START = `select public.sprint_start($1::uuid, $2::text, $3::text::jsonb, $4::text, $5::int) as v`;
const FINISH = `select public.sprint_finish($1::uuid, $2::uuid, $3::text, $4::int, $5::text,
  $6::text::jsonb, $7::text::jsonb, $8::text::jsonb) as v`;

describe("sprint_start and sprint_finish", () => {
  let db: Db;
  let me: string;
  let users = 0;

  const newUser = () => makeUser(db, `racer${users++}`);

  beforeAll(async () => {
    db = await createDb();
  }, 180_000);

  beforeEach(async () => {
    me = await newUser();
  }, 180_000);

  type Fn = { proname: string; prosecdef: boolean; config: string; src: string; roles: string[] };

  /** Fails as an assertion (not a SQL error) while the functions don't exist. */
  async function requireFns() {
    const r = await db.query<Fn>(
      `select p.proname, p.prosecdef, coalesce(array_to_string(p.proconfig, ';'), '') as config, p.prosrc as src,
              array(select x from unnest(array['anon', 'authenticated', 'service_role']) x
                     where has_function_privilege(x, p.oid, 'execute')) as roles
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname in ('sprint_start', 'sprint_finish')
        order by p.proname`,
    );
    expect(r.rows.map((f) => f.proname)).toEqual(["sprint_finish", "sprint_start"]);
    return r.rows;
  }

  async function asServer<T>(sql: string, params: unknown[]): Promise<T> {
    return db.transaction(async (tx) => {
      await tx.exec(`set local role service_role`);
      const r = await tx.query<{ v: T }>(sql, params);
      return r.rows[0].v;
    });
  }

  const start = (uid = me, preset = "zetamac") =>
    asServer<{ id: string; started_at: string }>(START, [uid, "seed-1", SETTINGS, preset, 120]);

  type FinishOpts = { uid?: string; status?: string; score?: number; reason?: string | null; answers?: unknown };
  const finish = (run: string, o: FinishOpts = {}) =>
    asServer<{ is_pb: boolean }>(FINISH, [
      o.uid ?? me,
      run,
      o.status ?? "verified",
      o.score ?? 1,
      o.reason ?? null,
      `[{"t_ms": 5, "key": "4"}]`,
      `{"tab_switches": 2}`,
      JSON.stringify(o.answers ?? []),
    ]);

  async function play(o: FinishOpts & { preset?: string } = {}) {
    const run = await start(o.uid ?? me, o.preset);
    return (await finish(run.id, o)).is_pb;
  }

  type Row = Record<string, unknown>;
  const readRun = async (id: string) =>
    (await db.query<Row>(`select * from sprint_runs where id = $1`, [id])).rows[0];
  const readAnswers = async (id: string) =>
    (
      await db.query<Row>(
        `select problem_index, typed_value, correct, t_ms, op, display
           from sprint_answers where run_id = $1 order by problem_index`,
        [id],
      )
    ).rows;

  const answer = (i: number, extra: object = {}) => ({
    problem_index: i,
    typed_value: "42",
    correct: true,
    t_ms: 900 * (i + 1),
    op: "mul",
    display: "6 x 7",
    ...extra,
  });

  /** `n` finished runs of `uid`, started `minutes` ago. */
  const addOldRuns = (uid: string, n: number, minutes: number) =>
    db.query(
      `insert into sprint_runs (user_id, seed, settings, preset, duration_sec, started_at, status)
       select $1, 'old', '{}'::jsonb, 'custom', 120, now() - make_interval(mins => $3), 'rejected'
         from generate_series(1, $2::int)`,
      [uid, n, minutes],
    );

  test("security definer, pinned search_path, only the server may execute, rows locked", async () => {
    for (const f of await requireFns()) {
      expect(f.prosecdef, f.proname).toBe(true);
      expect(f.config, f.proname).toMatch(/search_path=/);
      expect(f.roles, f.proname).toEqual(["service_role"]);
      expect(f.src, f.proname).toMatch(/\bfor\s+(no\s+key\s+)?update\b/i);
    }
  });

  test("browser roles can't call either function", async () => {
    await requireFns();
    const run = await start();
    for (const uid of [me, null]) {
      await expect(asUser(db, uid, START, [me, "s", SETTINGS, "zetamac", 120])).rejects.toThrow(/permission denied/);
      await expect(
        asUser(db, uid, FINISH, [me, run.id, "verified", 99, null, "[]", "{}", "[]"]),
      ).rejects.toThrow(/permission denied/);
    }
    expect(await readRun(run.id)).toMatchObject({ status: "pending", score: 0 });
  });

  test("start inserts a pending run and returns its id and start time", async () => {
    await requireFns();
    const v = await start();
    const run = await readRun(v.id);
    expect(run).toMatchObject({
      user_id: me,
      seed: "seed-1",
      settings: DEFAULT_SPRINT_SETTINGS,
      preset: "zetamac",
      duration_sec: 120,
      status: "pending",
      score: 0,
      submitted_at: null,
      ended_at: null,
    });
    expect(new Date(v.started_at).getTime()).toBe((run.started_at as Date).getTime());
    await expect(start(NOBODY)).rejects.toThrow(/no_profile/);
  });

  test("starting again expires the player's pending run, and nothing else", async () => {
    await requireFns();
    const other = await newUser();
    const theirs = await start(other);
    const done = await start();
    await finish(done.id, { score: 3 });
    const doneBefore = await readRun(done.id);
    const first = await start();
    const second = await start();
    const expired = await readRun(first.id);
    expect(expired).toMatchObject({ status: "expired", submitted_at: null });
    expect(expired.ended_at).not.toBeNull();
    expect(await readRun(done.id)).toEqual(doneBefore);
    expect(await readRun(theirs.id)).toMatchObject({ status: "pending", ended_at: null });
    const pending = await db.query(`select id from sprint_runs where user_id = $1 and status = 'pending'`, [me]);
    expect(pending.rows).toEqual([{ id: second.id }]);
  });

  test("60 starts in a rolling hour is the limit, per player", async () => {
    await requireFns();
    const other = await newUser();
    await addOldRuns(other, 70, 10);
    await addOldRuns(me, 70, 70); // too old to count
    await addOldRuns(me, 59, 50);
    const last = await start(); // the 60th
    await expect(start()).rejects.toThrow(/rate_limited/);
    expect(await readRun(last.id)).toMatchObject({ status: "pending", ended_at: null });
  });

  test("finish saves the result and its answers", async () => {
    await requireFns();
    const run = await start();
    const answers = [answer(0), answer(1, { correct: false, typed_value: "41", op: "sub", display: "50 - 8" })];
    expect(await finish(run.id, { score: 1, answers })).toEqual({ is_pb: true });
    const saved = await readRun(run.id);
    expect(saved).toMatchObject({
      status: "verified",
      score: 1,
      reject_reason: null,
      keylog: [{ t_ms: 5, key: "4" }],
      client_meta: { tab_switches: 2 },
    });
    expect(saved.submitted_at).not.toBeNull();
    expect(saved.ended_at).not.toBeNull();
    expect(await readAnswers(run.id)).toEqual(answers);

    const bad = await start();
    expect(await finish(bad.id, { status: "rejected", score: 9, reason: "too_fast" })).toEqual({ is_pb: false });
    const rejected = await readRun(bad.id);
    expect(rejected).toMatchObject({ status: "rejected", reject_reason: "too_fast" });
    expect(rejected.ended_at).not.toBeNull();
  });

  test("only the owner's pending run can be finished, once", async () => {
    await requireFns();
    const other = await newUser();
    const expired = await start();
    const run = await start();
    await expect(finish(run.id, { uid: other })).rejects.toThrow(/run_not_found/);
    await expect(finish(NOBODY)).rejects.toThrow(/run_not_found/);
    await expect(finish(expired.id)).rejects.toThrow(/run_not_pending/);
    expect(await readRun(run.id)).toMatchObject({ status: "pending" });

    await finish(run.id, { score: 4, answers: [answer(0)] });
    const before = await readRun(run.id);
    await expect(finish(run.id, { score: 50, answers: [answer(1)] })).rejects.toThrow(/run_not_pending/);
    expect(await readRun(run.id)).toEqual(before);
    expect(await readAnswers(run.id)).toHaveLength(1);
  });

  test("a bad answer saves nothing, and the run can still be finished", async () => {
    await requireFns();
    const run = await start();
    const before = await readRun(run.id);
    const bad = [answer(0), answer(1, { op: "pow" }), answer(1, { t_ms: -1 }), answer(1, { correct: null })];
    for (const b of bad) {
      await expect(finish(run.id, { score: 2, answers: [answer(0), b] }), JSON.stringify(b)).rejects.toThrow();
      expect(await readRun(run.id)).toEqual(before);
      expect(await readAnswers(run.id)).toEqual([]);
    }
    await finish(run.id, { score: 2, answers: [answer(0), answer(1)] });
    expect(await readAnswers(run.id)).toHaveLength(2);
  });

  test("a PB is a verified zetamac score strictly above the player's previous best", async () => {
    await requireFns();
    const other = await newUser();
    expect(await play({ uid: other, score: 90 })).toBe(true);
    expect(await play({ score: 0 })).toBe(false);
    expect(await play({ score: 80, preset: "custom" })).toBe(false);
    expect(await play({ score: 70, status: "rejected", reason: "too_fast" })).toBe(false);
    expect(await play({ score: 10 })).toBe(true); // none of the above set a best
    expect(await play({ score: 10 })).toBe(false);
    expect(await play({ score: 9 })).toBe(false);
    expect(await play({ score: 11 })).toBe(true);
  });
});

describe("sprint start and finish docs", () => {
  test("the migration says it must not go to prod, the README lists both functions", () => {
    const path = join(ROOT, "supabase/migrations/20261130170000_sprint_start_finish.sql");
    expect(existsSync(path)).toBe(true);
    expect(readFileSync(path, "utf8")).toMatch(/must not be pushed to prod/i);
    const readme = readFileSync(join(ROOT, "supabase/README.md"), "utf8");
    expect(readme).toContain("sprint_start(");
    expect(readme).toContain("sprint_finish(");
  });
});
