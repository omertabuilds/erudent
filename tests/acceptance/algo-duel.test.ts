import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { asUser, createDb, makeUser, type Db } from "../db/harness";

// Algo Duel DB layer: algo_duel flag (off), discipline_ratings apart from math Elo,
// 20-minute algo matches scored by hidden tests passed then time, service-role-only judge RPCs.

const ROOT = join(__dirname, "../..");
const MIGRATION = join(ROOT, "supabase/migrations/20261220110000_algo_duel.sql");
const DB_TEST = join(ROOT, "tests/db/algo_duel.test.ts");

const CLAIM = `select public.code_judge_claim($1::uuid, $2::uuid) as v`;
const RECORD = `select public.code_judge_record($1::uuid, $2::int, $3::int) as v`;

describe("algo duel backend", () => {
  let db: Db;
  let n = 0;
  const newUser = (elo = 900, played = 0) => makeUser(db, `coder${n++}`, elo, played);

  beforeAll(async () => {
    db = await createDb();
  }, 180_000);

  /** Fails as an assertion (not a SQL error) while the schema is missing. */
  async function requireSchema() {
    const t = await db.query<{ ok: boolean }>(
      `select to_regclass(x) is not null as ok
         from unnest(array['public.discipline_ratings', 'public.algo_matches', 'public.algo_submissions']) x`,
    );
    expect(t.rows.map((r) => r.ok)).toEqual([true, true, true]);
    const f = await db.query<{ proname: string; prosecdef: boolean; roles: string[] }>(
      `select p.proname, p.prosecdef,
              array(select x from unnest(array['anon', 'authenticated', 'service_role']) x
                     where has_function_privilege(x, p.oid, 'execute')) as roles
         from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
        where ns.nspname = 'public' and p.proname in ('code_judge_claim', 'code_judge_record')
        order by p.proname`,
    );
    expect(f.rows.map((r) => r.proname)).toEqual(["code_judge_claim", "code_judge_record"]);
    return f.rows;
  }

  async function asServer<T>(sql: string, params: unknown[]): Promise<T> {
    return db.transaction(async (tx) => {
      await tx.exec(`set local role service_role`);
      const r = await tx.query<{ v: T }>(sql, params);
      return r.rows[0].v;
    });
  }

  const claim = (m: string, u: string) => asServer<string>(CLAIM, [m, u]);
  const record = (s: string, passed: number, total = 10) => asServer<unknown>(RECORD, [s, passed, total]);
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

  type Row = Record<string, unknown>;
  const readMatch = async (m: string) =>
    (await db.query<Row>(`select status, winner from algo_matches where id = $1`, [m])).rows[0];

  type Sub = { user: string; minute: number; passed: number };
  /** Claim every submission while live, end the match, stamp the times, then judge them in order. */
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
    for (let i = 0; i < subs.length; i++) await record(ids[i], subs[i].passed);
    return readMatch(m);
  }

  const ratings = async (uid: string) =>
    (
      await db.query<{ discipline: string; rating: number; games: number }>(
        `select discipline, rating, games from discipline_ratings where user_id = $1 order by discipline`,
        [uid],
      )
    ).rows;

  test("algo_duel is off by default and both RPCs refuse while it is off", async () => {
    await requireSchema();
    const s = await db.query(`select enabled from private.settings where key = 'algo_duel'`);
    expect(s.rows).toEqual([{ enabled: false }]);
    const e = await db.query<{ v: boolean }>(`select private.algo_duel_enabled() as v`);
    expect(e.rows[0].v).toBe(false);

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

  test("only service_role may execute the judge RPCs; browser roles are refused and nothing is written", async () => {
    for (const f of await requireSchema()) {
      expect(f.prosecdef, f.proname).toBe(true);
      expect(f.roles, f.proname).toEqual(["service_role"]);
    }
    await setFlag(true);
    const a = await newUser();
    const b = await newUser();
    const m = await newMatch(a, b);
    for (const uid of [a, null]) {
      await expect(asUser(db, uid, CLAIM, [m, a])).rejects.toThrow(/permission denied|forbidden/);
    }
    const sub = await claim(m, a);
    for (const uid of [a, null]) {
      await expect(asUser(db, uid, RECORD, [sub, 10, 10])).rejects.toThrow(/permission denied|forbidden/);
    }
    const subs = await db.query(`select tests_passed, judged_at from algo_submissions where match_id = $1`, [m]);
    expect(subs.rows).toEqual([{ tests_passed: null, judged_at: null }]);
  });

  test("a match lasts 20 minutes, claims need a live match and a player, results are validated", async () => {
    await requireSchema();
    await setFlag(true);
    const a = await newUser();
    const b = await newUser();
    const outsider = await newUser();
    const m = await newMatch(a, b);
    const len = await db.query<{ s: number; status: string }>(
      `select extract(epoch from ends_at - started_at)::int as s, status from algo_matches where id = $1`,
      [m],
    );
    expect(len.rows).toEqual([{ s: 1200, status: "active" }]);

    await expect(claim(m, outsider)).rejects.toThrow(/match_not_found/);
    await expect(claim("00000000-0000-4000-8000-000000000000", a)).rejects.toThrow(/match_not_found/);

    const sub = await claim(m, a);
    await expect(record(sub, 11, 10)).rejects.toThrow(/invalid_result/);
    await expect(record(sub, -1, 10)).rejects.toThrow(/invalid_result/);
    await expect(record("00000000-0000-4000-8000-000000000000", 1, 10)).rejects.toThrow(/submission_not_found/);
    await record(sub, 10, 10);
    await expect(record(sub, 9, 10)).rejects.toThrow(/submission_already_judged/);

    // Before ends_at nothing finishes, even with a perfect score.
    expect(await readMatch(m)).toEqual({ status: "active", winner: null });

    await endMatch(m);
    await expect(claim(m, b)).rejects.toThrow(/match_not_active/);
  });

  test("more hidden tests passed wins, even when submitted later", async () => {
    await requireSchema();
    await setFlag(true);
    const a = await newUser();
    const b = await newUser();
    const m = await newMatch(a, b);
    const done = await play(m, [
      { user: a, minute: 1, passed: 3 },
      { user: b, minute: 15, passed: 7 },
    ]);
    expect(done).toEqual({ status: "finished", winner: b });
  });

  test("equal tests passed: the earlier submission that reached that score wins; a later worse one doesn't lower the best", async () => {
    await requireSchema();
    await setFlag(true);
    const a = await newUser();
    const b = await newUser();
    const m = await newMatch(a, b);
    const done = await play(m, [
      { user: a, minute: 1, passed: 4 },
      { user: b, minute: 3, passed: 2 },
      { user: b, minute: 8, passed: 6 },
      { user: a, minute: 10, passed: 6 },
      { user: a, minute: 12, passed: 6 },
      { user: b, minute: 14, passed: 1 },
    ]);
    expect(done).toEqual({ status: "finished", winner: b });

    const c = await newUser();
    const d = await newUser();
    const m2 = await newMatch(c, d);
    const draw = await play(m2, [
      { user: c, minute: 5, passed: 5 },
      { user: d, minute: 5, passed: 5 },
    ]);
    expect(draw).toEqual({ status: "finished", winner: null });
    expect(await ratings(c)).toEqual([{ discipline: "code", rating: 900, games: 1 }]);
    expect(await ratings(d)).toEqual([{ discipline: "code", rating: 900, games: 1 }]);
  });

  test("finishing moves code discipline ratings only; math Elo and matches played stay put", async () => {
    await requireSchema();
    await setFlag(true);
    const a = await newUser(1234, 12);
    const b = await newUser(1100, 3);
    const m = await newMatch(a, b);
    const done = await play(m, [
      { user: a, minute: 2, passed: 9 },
      { user: b, minute: 4, passed: 2 },
    ]);
    expect(done).toEqual({ status: "finished", winner: a });

    const p = await db.query(`select id, elo, matches_played from profiles where id = any($1::uuid[]) order by elo desc`, [
      [a, b],
    ]);
    expect(p.rows).toEqual([
      { id: a, elo: 1234, matches_played: 12 },
      { id: b, elo: 1100, matches_played: 3 },
    ]);

    const ra = await ratings(a);
    const rb = await ratings(b);
    expect(ra.map((r) => [r.discipline, r.games])).toEqual([["code", 1]]);
    expect(rb.map((r) => [r.discipline, r.games])).toEqual([["code", 1]]);
    expect(ra[0].rating).toBeGreaterThan(900);
    expect(rb[0].rating).toBeLessThan(900);
  });
});

describe("algo duel files", () => {
  test("the migration seeds algo_duel off and never touches profiles.elo", () => {
    expect(existsSync(MIGRATION)).toBe(true);
    const sql = readFileSync(MIGRATION, "utf8").replace(/--.*$/gm, "");
    expect(sql).toMatch(/'algo_duel'\s*,\s*false/);
    expect(sql).not.toMatch(/\belo\b\s*=/i);
    expect(sql).not.toMatch(/\bmatches_played\b/i);
  });

  test("tests/db/algo_duel.test.ts uses the harness with a 180 s createDb hook and covers the judge RPCs", () => {
    expect(existsSync(DB_TEST)).toBe(true);
    const src = readFileSync(DB_TEST, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    expect(src).toMatch(/from\s+["']\.\/harness["']/);
    expect(src).toMatch(/\bbefore(?:Each|All)\(\s*async[\s\S]*?createDb\(\)[\s\S]*?,\s*180_?000\s*,?\s*\)/);
    expect(src).toMatch(/code_judge_claim/);
    expect(src).toMatch(/code_judge_record/);
    expect(src).toMatch(/algo_duel/);
    expect(src).toMatch(/\belo\b/);
    expect((src.match(/\b(?:test|it)\(\s*["'`]/g) ?? []).length).toBeGreaterThanOrEqual(4);
  });
});
