import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import { friendlyError, type SprintRunsPage } from "@/lib/erudent";
import { DEFAULT_SPRINT_SETTINGS } from "@/lib/sprint";
import { createDb, makeUser, rpc, type Db } from "./harness";

// get_sprint_runs edge cases: session settings, forged cursors, rows without a date, privileges.

let db: Db;
let me: string;
let users = 0;

beforeAll(async () => {
  db = await createDb();
}, 180_000);

beforeEach(async () => {
  me = await makeUser(db, `historian${users++}`);
}, 180_000);

async function addRun(score: number, ended: string | null, status = "verified") {
  await db.query(
    `insert into sprint_runs (user_id, seed, settings, preset, score, duration_sec, ended_at, status)
     values ($1, 'seed', $2::text::jsonb, 'zetamac', $3, 120, $4::text::timestamptz, $5)`,
    [me, JSON.stringify(DEFAULT_SPRINT_SETTINGS), score, ended, status],
  );
}

/** 21 runs a second apart, so there's one more than a page. */
async function add21Runs() {
  for (let i = 1; i <= 21; i++) await addRun(i, `2026-01-01T00:00:${String(i).padStart(2, "0")}Z`);
}

const getPage = (cursor: string | null = null, uid = me) => rpc<SprintRunsPage>(db, uid, "get_sprint_runs", [cursor]);

/** The same call in a session with its own TimeZone and DateStyle. */
async function getPageIn(timeZone: string, dateStyle: string, cursor: string | null) {
  return db.transaction(async (tx) => {
    await tx.query(
      `select set_config('request.jwt.claim.sub', $1, true),
              set_config('TimeZone', $2, true), set_config('DateStyle', $3, true)`,
      [me, timeZone, dateStyle],
    );
    await tx.exec(`set local role authenticated`);
    const r = await tx.query<{ v: SprintRunsPage }>(`select public.get_sprint_runs($1) as v`, [cursor]);
    return r.rows[0].v;
  });
}

describe("get_sprint_runs", () => {
  test("pages don't depend on the session's TimeZone or DateStyle", async () => {
    // Around New York's autumn clock change, where local times repeat. 02/11 also reads as 11 February.
    for (let i = 1; i <= 25; i++) {
      await addRun(i, `2025-11-02T05:${30 + i}:00.00000${i % 10}Z`);
    }
    const first = await getPage();
    const second = await getPage(first.cursor);
    expect(first.runs).toHaveLength(20);
    expect(first.runs[0].date).toBe("2025-11-02T05:55:00.000005Z");
    expect(second.runs.map((r) => r.score)).toEqual([5, 4, 3, 2, 1]);

    const sessions = [
      ["America/New_York", "SQL, DMY"],
      ["Asia/Kathmandu", "German, DMY"],
      ["Pacific/Kiritimati", "Postgres, MDY"],
    ];
    for (const [i, [zone, style]] of sessions.entries()) {
      const a = await getPageIn(zone, style, null);
      expect(a, zone).toEqual(first);
      const [otherZone, otherStyle] = sessions[(i + 1) % sessions.length];
      expect(await getPageIn(otherZone, otherStyle, a.cursor), `${zone} then ${otherZone}`).toEqual(second);
    }
  });

  test("a cursor is one line of '<UTC time>|<id>' in base64", async () => {
    await add21Runs();
    const { cursor } = await getPage();
    expect(cursor).not.toMatch(/\s/);
    expect(atob(cursor!)).toMatch(/^2026-01-01T00:00:02\.000000Z\|[0-9a-f-]{36}$/);
  });

  test("valid base64 with a bad date, uuid or shape raises exactly invalid_cursor", async () => {
    const id = randomUUID();
    const time = "2026-01-01T00:00:00.000000Z";
    const bad = [
      `2026-02-30T00:00:00.000000Z|${id}`,
      `2026-13-01T00:00:00.000000Z|${id}`,
      `0000-01-01T00:00:00.000000Z|${id}`,
      `2026-01-01T25:00:00.000000Z|${id}`,
      `2026-01-01T00:00:00Z|${id}`,
      `2026-01-01T00:00:00.000000+00|${id}`,
      `infinity|${id}`,
      `${time}|${id.slice(1)}`,
      `${time}|g${id.slice(1)}`,
      `${time}|`,
      time,
      `${time}|${id}|`,
      `${time}|${id}\n`,
      ` ${time}|${id}`,
      `${time}|${id}\0`,
    ];
    expect(await getPage(btoa(`${time}|${id}`)), "the well-formed one").toEqual({ runs: [], cursor: null });
    for (const text of bad) {
      await expect(getPage(btoa(text)), JSON.stringify(text)).rejects.toThrow(/^invalid_cursor$/);
    }
    for (const cursor of ["", "abc", "/////w==", "AAAA"]) {
      await expect(getPage(cursor), JSON.stringify(cursor)).rejects.toThrow(/^invalid_cursor$/);
    }
    expect(friendlyError(new Error("invalid_cursor"))).toBe("Couldn't load more runs. Refresh and try again.");
  });

  test("an ended run without a date is left out", async () => {
    for (const status of ["verified", "rejected", "expired"]) await addRun(9, null, status);
    expect(await getPage()).toEqual({ runs: [], cursor: null });
    await addRun(1, "2026-01-01T00:00:00Z");
    expect((await getPage()).runs.map((r) => r.score)).toEqual([1]);
  });

  test("someone else's cursor only ever shows your own runs", async () => {
    await add21Runs();
    const { cursor } = await getPage();
    const other = await makeUser(db, `historian${users++}`);
    expect(await getPage(cursor, other)).toEqual({ runs: [], cursor: null });
  });

  test("no profile and no invitation code: the empty result", async () => {
    const id = randomUUID();
    await db.query(`insert into auth.users (id) values ($1)`, [id]);
    expect(await getPage(null, id)).toEqual({ runs: [], cursor: null });
  });

  test("signed-out visitors can't run it, signed-in players and the server can", async () => {
    const r = await db.query(
      `select role, has_function_privilege(role, 'public.get_sprint_runs(text)', 'execute') as ok
         from unnest(array['anon', 'authenticated', 'service_role']) as role`,
    );
    expect(r.rows).toEqual([
      { role: "anon", ok: false },
      { role: "authenticated", ok: true },
      { role: "service_role", ok: true },
    ]);
  });
});
