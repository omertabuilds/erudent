import { beforeAll, describe, expect, test } from "vitest";
import { createDb, makeUser, rpc, type Db } from "./harness";

// Cheat flags: the returned count, ban lengths at 3/6/9, and revoked bans.

let db: Db;
let users = 0;

beforeAll(async () => {
  db = await createDb();
}, 180_000);

async function addFlag(uid: string) {
  const r = await db.query<{ n: number }>(`select private.add_cheat_flag($1::uuid, null, null, 'paste') as n`, [uid]);
  return r.rows[0].n;
}

describe("cheat_bans", () => {
  test("returns the running count and bans at 3, 6 and 9 only", async () => {
    const u = await makeUser(db, `flagged${users++}`);
    const counts: number[] = [];
    for (let i = 0; i < 10; i++) counts.push(await addFlag(u));
    expect(counts).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

    const bans = await db.query<{ flag_count: number; days: number | null }>(
      `select flag_count, extract(epoch from ends_at - starts_at)::int / 86400 as days
         from bans where user_id = $1 order by flag_count`,
      [u],
    );
    expect(bans.rows).toEqual([
      { flag_count: 3, days: 3 },
      { flag_count: 6, days: 7 },
      { flag_count: 9, days: null },
    ]);
  });

  test("a revoked ban isn't active", async () => {
    const u = await makeUser(db, `flagged${users++}`);
    for (let i = 0; i < 3; i++) await addFlag(u);
    expect(await rpc(db, u, "my_ban")).toMatchObject({ flagCount: 3 });
    await db.query(`update bans set revoked_at = now() where user_id = $1`, [u]);
    expect(await rpc(db, u, "my_ban")).toBeNull();
    const r = await db.query<{ id: number | null }>(`select (private.active_ban($1::uuid)).id as id`, [u]);
    expect(r.rows[0].id).toBeNull();
  });
});
