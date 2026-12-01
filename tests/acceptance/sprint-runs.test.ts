import { beforeEach, describe, expect, test } from "vitest";
import * as erudent from "@/lib/erudent";
import { asUser, createDb, makeUser, type Db } from "../db/harness";

// Sprint storage: owners read their own runs and answers; only server code (service_role) writes.

let db: Db;

beforeEach(async () => {
  // Like a real Supabase project: new public tables are open to browser roles until a migration closes them.
  db = await createDb({
    "20261105000000_core.sql": async (d) => {
      await d.exec(`alter default privileges in schema public grant all on tables to anon, authenticated`);
    },
  });
});

const TABLES = ["sprint_runs", "sprint_answers"] as const;

/** Fails as an assertion (not a SQL error) while the tables don't exist. */
async function requireTables() {
  const r = await db.query<{ table_name: string }>(
    `select table_name from information_schema.tables
      where table_schema = 'public' and table_name in ('sprint_runs', 'sprint_answers') order by 1`,
  );
  expect(r.rows.map((x) => x.table_name)).toEqual(["sprint_answers", "sprint_runs"]);
}

/** A run with one answer, written as the server would. */
async function serverRun(uid: string, preset = "zetamac") {
  return db.transaction(async (tx) => {
    await tx.exec(`set local role service_role`);
    const r = await tx.query<{ id: string }>(
      `insert into public.sprint_runs (user_id, seed, settings, preset, score, duration_sec, started_at)
       values ($1, 'seed-1', '{"durationSec":120,"ops":{}}'::jsonb, $2, 7, 120, '2026-01-01T00:00:00Z') returning id`,
      [uid, preset],
    );
    const id = r.rows[0].id;
    await tx.query(
      `insert into public.sprint_answers (run_id, problem_index, typed_value, correct, t_ms) values ($1, 0, '42', true, 900)`,
      [id],
    );
    return id;
  });
}

const DENIED = /permission denied|row-level security/;

describe("sprint storage", () => {
  test("has every column, with json where the ticket asks for it", async () => {
    await requireTables();
    const r = await db.query<{ table_name: string; column_name: string; data_type: string }>(
      `select table_name, column_name, data_type from information_schema.columns
        where table_schema = 'public' and table_name in ('sprint_runs', 'sprint_answers')`,
    );
    const cols = (t: string) => r.rows.filter((c) => c.table_name === t).map((c) => c.column_name);
    expect(cols("sprint_runs")).toEqual(
      expect.arrayContaining([
        "id", "user_id", "seed", "settings", "preset", "score", "duration_sec", "started_at",
        "submitted_at", "status", "reject_reason", "client_meta", "keylog",
      ]),
    );
    expect(cols("sprint_answers")).toEqual(
      expect.arrayContaining(["run_id", "problem_index", "typed_value", "correct", "t_ms"]),
    );
    const json = r.rows.filter((c) => c.data_type === "jsonb").map((c) => c.column_name).sort();
    expect(json).toEqual(["client_meta", "keylog", "settings"]);
  });

  test("has the history and best-score indexes", async () => {
    await requireTables();
    const r = await db.query<{ indexdef: string }>(
      `select indexdef from pg_indexes where schemaname = 'public' and tablename = 'sprint_runs'`,
    );
    const defs = r.rows.map((x) => x.indexdef).join("\n");
    expect(defs).toMatch(/\(user_id, submitted_at DESC( NULLS LAST)?\)/);
    expect(defs).toMatch(/\(user_id, preset, score DESC( NULLS LAST)?\)/);
  });

  test("a new run is pending; only known presets and statuses are accepted", async () => {
    await requireTables();
    const a = await makeUser(db, "alice");
    const id = await serverRun(a);
    const status = async () =>
      (await db.query<{ status: string }>(`select status from sprint_runs where id = $1`, [id])).rows[0].status;
    expect(await status()).toBe("pending");
    for (const s of ["verified", "rejected"]) {
      await db.query(`update sprint_runs set status = $2 where id = $1`, [id, s]);
      expect(await status()).toBe(s);
    }
    await expect(db.query(`update sprint_runs set status = 'cheated' where id = $1`, [id])).rejects.toThrow();
    await serverRun(a, "custom");
    await expect(serverRun(a, "other")).rejects.toThrow();
  });

  test("deleting a run deletes its answers", async () => {
    await requireTables();
    const a = await makeUser(db, "alice");
    const id = await serverRun(a);
    await db.query(`delete from sprint_runs where id = $1`, [id]);
    const left = await db.query(`select 1 from sprint_answers where run_id = $1`, [id]);
    expect(left.rows).toEqual([]);
  });

  test("players read only their own runs and answers; signed out reads nothing", async () => {
    await requireTables();
    const a = await makeUser(db, "alice");
    const b = await makeUser(db, "bob");
    const runA = await serverRun(a);
    const runB = await serverRun(b);
    for (const [uid, run] of [[a, runA], [b, runB]]) {
      expect(await asUser(db, uid, `select id from public.sprint_runs`)).toEqual([{ id: run }]);
      expect(await asUser(db, uid, `select run_id from public.sprint_answers`)).toEqual([{ run_id: run }]);
    }
    for (const t of TABLES) {
      const rows = await asUser(db, null, `select * from public.${t}`).catch((e: Error) => {
        expect(e.message).toMatch(DENIED);
        return [];
      });
      expect(rows).toEqual([]);
    }
  });

  test("the browser can't write, even to the player's own run", async () => {
    await requireTables();
    const a = await makeUser(db, "alice");
    const run = await serverRun(a);
    const writes: [string, unknown[]][] = [
      [
        `insert into public.sprint_runs (user_id, seed, settings, preset, score, duration_sec, started_at)
         values ($1, 's', '{}'::jsonb, 'zetamac', 999, 120, '2026-01-01T00:00:00Z')`,
        [a],
      ],
      [`update public.sprint_runs set score = 999 where id = $1`, [run]],
      [`delete from public.sprint_runs where id = $1`, [run]],
      [
        `insert into public.sprint_answers (run_id, problem_index, typed_value, correct, t_ms) values ($1, 1, '1', true, 1)`,
        [run],
      ],
      [`update public.sprint_answers set correct = false where run_id = $1`, [run]],
      [`delete from public.sprint_answers where run_id = $1`, [run]],
    ];
    for (const [sql, params] of writes) {
      await expect(asUser(db, a, sql, params), sql).rejects.toThrow(DENIED);
    }
    const row = await db.query(`select score from sprint_runs where id = $1`, [run]);
    expect(row.rows).toEqual([{ score: 7 }]);
  });

  test("row level security is on and browser roles hold no write privilege", async () => {
    await requireTables();
    for (const t of TABLES) {
      const rls = await db.query<{ on: boolean }>(
        `select relrowsecurity as "on" from pg_class where oid = $1::text::regclass`,
        [`public.${t}`],
      );
      expect(rls.rows[0].on, t).toBe(true);
      for (const role of ["anon", "authenticated"]) {
        // TRUNCATE matters most here: row level security doesn't cover it.
        for (const priv of ["INSERT", "UPDATE", "DELETE", "TRUNCATE"]) {
          const r = await db.query<{ ok: boolean }>(
            `select has_table_privilege($1::text, $2::text, $3::text) as ok`,
            [role, `public.${t}`, priv],
          );
          expect(r.rows[0].ok, `${role} ${priv} ${t}`).toBe(false);
        }
      }
    }
  });

  test("the app's types list the same presets and statuses", () => {
    const mod = erudent as unknown as Record<string, unknown>;
    expect(mod.SPRINT_PRESETS).toEqual(["zetamac", "custom"]);
    expect(mod.SPRINT_RUN_STATUSES).toEqual(["pending", "verified", "rejected", "expired"]);
  });
});
