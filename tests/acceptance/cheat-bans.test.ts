import { beforeAll, describe, expect, test } from "vitest";
import { asUser, createDb, makeUser, type Db } from "../db/harness";

// Cheat flags and bans: 3 / 6 / 9 flags give a 3-day / 7-day / permanent ban.

let db: Db;
let users = 0;
const newUser = () => makeUser(db, `cheater${users++}`);

beforeAll(async () => {
  // Like a real Supabase project: new public tables are open to browser roles until a migration closes them.
  db = await createDb({
    "20261105000000_core.sql": async (d) => {
      await d.exec(`alter default privileges in schema public grant all on tables to anon, authenticated`);
    },
  });
}, 180_000);

/** Fails as an assertion (not a SQL error) while the tables and functions don't exist. */
async function requireSchema() {
  const t = await db.query<{ table_name: string }>(
    `select table_name from information_schema.tables
      where table_schema = 'public' and table_name in ('cheat_flags', 'bans') order by 1`,
  );
  expect(t.rows.map((x) => x.table_name)).toEqual(["bans", "cheat_flags"]);
  const f = await db.query<{ name: string }>(
    `select n.nspname || '.' || p.proname as name from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where (n.nspname, p.proname) in (('private', 'add_cheat_flag'), ('private', 'active_ban'), ('public', 'my_ban'))
      order by 1`,
  );
  expect(f.rows.map((x) => x.name)).toEqual(["private.active_ban", "private.add_cheat_flag", "public.my_ban"]);
}

async function newMatch() {
  const r = await db.query<{ id: string }>(`insert into public.matches (mode) values ('ranked') returning id`);
  return r.rows[0].id;
}

async function flag(uid: string, n = 1, kind = "paste") {
  const match = await newMatch();
  for (let i = 0; i < n; i++) {
    await db.query(`select private.add_cheat_flag($1::uuid, $2::uuid, $3::text, $4::text)`, [uid, match, "A", kind]);
  }
}

type Ban = { flag_count: number; permanent: boolean; is3: boolean; is7: boolean };

async function bansOf(uid: string) {
  const r = await db.query<Ban>(
    `select flag_count, ends_at is null as permanent,
            ends_at - starts_at = interval '3 days' as is3,
            ends_at - starts_at = interval '7 days' as is7
       from public.bans where user_id = $1 order by flag_count`,
    [uid],
  );
  return r.rows;
}

async function activeBanUser(uid: string) {
  const r = await db.query<{ u: string | null }>(`select (private.active_ban($1::uuid)).user_id as u`, [uid]);
  return r.rows[0].u;
}

const myBan = async (uid: string) =>
  (await asUser<{ v: Record<string, unknown> | null }>(db, uid, `select public.my_ban() as v`))[0].v;

const DENIED = /permission denied|row-level security/;

describe("cheat flags and bans", () => {
  test("flags 3, 6 and 9 give a 3-day, 7-day and permanent ban; nothing else bans", async () => {
    await requireSchema();
    const u = await newUser();
    await flag(u, 2);
    expect(await bansOf(u)).toEqual([]);
    expect(await activeBanUser(u)).toBeNull();

    await flag(u, 1, "tab_forfeit");
    expect(await bansOf(u)).toEqual([{ flag_count: 3, permanent: false, is3: true, is7: false }]);

    await flag(u, 2);
    expect(await bansOf(u)).toHaveLength(1);
    await flag(u, 1);
    expect((await bansOf(u))[1]).toEqual({ flag_count: 6, permanent: false, is3: false, is7: true });

    await flag(u, 3);
    const bans = await bansOf(u);
    expect(bans).toHaveLength(3);
    expect(bans[2]).toMatchObject({ flag_count: 9, permanent: true });

    await flag(u, 3);
    expect(await bansOf(u)).toHaveLength(3);
    const flags = await db.query<{ n: number }>(`select count(*)::int as n from public.cheat_flags where user_id = $1`, [u]);
    expect(flags.rows[0].n).toBe(12);
  });

  test("active ban: the latest-ending one, permanent beats timed", async () => {
    await requireSchema();
    const u = await newUser();
    await flag(u, 3);
    expect(await activeBanUser(u)).toBe(u);
    expect(await myBan(u)).toMatchObject({ flagCount: 3 });
    await flag(u, 3);
    expect(await myBan(u)).toMatchObject({ flagCount: 6 });
    await flag(u, 3);
    const b = await myBan(u);
    expect(b).toMatchObject({ flagCount: 9, endsAt: null });
    expect(b?.startsAt).toBeTruthy();
  });

  test("a revoked ban isn't active, nor is an expired one", async () => {
    await requireSchema();
    const u = await newUser();
    await flag(u, 3);
    expect(await activeBanUser(u)).toBe(u);
    await db.query(`update public.bans set revoked_at = now() where user_id = $1`, [u]);
    expect(await activeBanUser(u)).toBeNull();
    expect(await myBan(u)).toBeNull();

    const v = await newUser();
    await flag(v, 3);
    await db.query(
      `update public.bans set starts_at = now() - interval '4 days', ends_at = now() - interval '1 day' where user_id = $1`,
      [v],
    );
    expect(await activeBanUser(v)).toBeNull();
    expect(await myBan(v)).toBeNull();
  });

  test("unknown flag kinds are rejected", async () => {
    await requireSchema();
    const u = await newUser();
    await expect(flag(u, 1, "other")).rejects.toThrow();
  });

  test("players read only their own flags and bans; my_ban is per user and needs sign-in", async () => {
    await requireSchema();
    const a = await newUser();
    const b = await newUser();
    await flag(a, 3);
    expect(await asUser(db, a, `select user_id from public.cheat_flags`)).toHaveLength(3);
    expect(await asUser(db, b, `select user_id from public.cheat_flags`)).toEqual([]);
    expect(await asUser(db, a, `select user_id from public.bans`)).toEqual([{ user_id: a }]);
    expect(await asUser(db, b, `select user_id from public.bans`)).toEqual([]);
    expect(await myBan(b)).toBeNull();
    for (const t of ["cheat_flags", "bans"]) {
      const rows = await asUser(db, null, `select * from public.${t}`).catch((e: Error) => {
        expect(e.message).toMatch(DENIED);
        return [];
      });
      expect(rows).toEqual([]);
    }
    await expect(asUser(db, null, `select public.my_ban()`)).rejects.toThrow();
  });

  test("the browser can't write flags or bans, or call the private functions", async () => {
    await requireSchema();
    const a = await newUser();
    await flag(a, 3);
    const writes: [string, unknown[]][] = [
      [`insert into public.cheat_flags (user_id, kind) values ($1, 'paste')`, [a]],
      [`delete from public.cheat_flags where user_id = $1`, [a]],
      [`update public.bans set revoked_at = now() where user_id = $1`, [a]],
      [`delete from public.bans where user_id = $1`, [a]],
      [`insert into public.bans (user_id, flag_count) values ($1, 0)`, [a]],
    ];
    for (const [sql, params] of writes) {
      await expect(asUser(db, a, sql, params), sql).rejects.toThrow(DENIED);
    }
    await expect(
      asUser(db, a, `select private.add_cheat_flag($1::uuid, null::uuid, null::text, 'paste'::text)`, [a]),
    ).rejects.toThrow(/permission denied/);
    await expect(asUser(db, a, `select private.active_ban($1::uuid)`, [a])).rejects.toThrow(/permission denied/);
    expect(await activeBanUser(a)).toBe(a);

    for (const t of ["cheat_flags", "bans"]) {
      const rls = await db.query<{ on: boolean }>(
        `select relrowsecurity as "on" from pg_class where oid = $1::text::regclass`,
        [`public.${t}`],
      );
      expect(rls.rows[0].on, t).toBe(true);
      for (const role of ["anon", "authenticated"]) {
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
});
