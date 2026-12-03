import { beforeEach, describe, expect, test } from "vitest";
import { asUser, createDb, makeUser, rpc, type Db } from "./harness";

// Moderated profile media (20261203120000_moderated_media): uploads wait in a private bucket
// until the moderate-media Edge Function (service_role) approves or rejects them.

let db: Db;
let me: string;
let other: string;

beforeEach(async () => {
  db = await createDb();
  me = await makeUser(db, "eliam");
  other = await makeUser(db, "chris");
});

type Player = { avatar_path: string | null; banner_path: string | null; avatar_review: string | null; banner_review: string | null };
const myPlayer = async (uid: string) => (await asUser<Player>(db, uid, `select * from public.my_player()`))[0];

/** Upload into media-pending as `uid`, through the storage policies. */
const uploadPending = (uid: string, name: string) =>
  asUser(db, uid, `insert into storage.objects (bucket_id, name, owner) values ('media-pending', $1, $2)`, [name, uid]);

const submit = (uid: string, kind: string, path: string, mime = "image/gif") => rpc<string>(db, uid, "submit_media", [kind, path, mime]);

/** Call a function as the Edge Function does: service_role, no signed-in user. */
async function asService<T>(sql: string, params: unknown[] = []) {
  return db.transaction(async (tx) => {
    await tx.exec(`set local role service_role`);
    return (await tx.query<{ v: T }>(sql, params)).rows[0]?.v;
  });
}
const finish = (id: string, status: string, publicPath: string | null, reason: string | null = null) =>
  asService<{ user_id: string; kind: string; remove: string[] }>(
    `select public.media_review_finish($1, $2, $3, $4, '{}'::jsonb, 'auto') as v`,
    [id, status, publicPath, reason],
  );

/** Upload and submit one file. */
async function pending(uid: string, kind: "avatar" | "banner", n = 1, mime = "image/gif") {
  const path = `${uid}/${kind}-${n}.${mime === "image/gif" ? "gif" : "webp"}`;
  await uploadPending(uid, path);
  return { id: await submit(uid, kind, path, mime), path };
}

describe("buckets", () => {
  test("banners is public and media-pending is private, 8 MB, images and GIFs", async () => {
    const res = await db.query(
      `select id, public, file_size_limit, allowed_mime_types from storage.buckets where id in ('banners', 'media-pending') order by id`,
    );
    const types = ["image/jpeg", "image/png", "image/webp", "image/gif"];
    expect(res.rows).toEqual([
      { id: "banners", public: true, file_size_limit: 8388608, allowed_mime_types: types },
      { id: "media-pending", public: false, file_size_limit: 8388608, allowed_mime_types: types },
    ]);
  });

  test("you can upload to media-pending only in your own folder, and can't read it back", async () => {
    await uploadPending(me, `${me}/avatar-1.gif`);
    await expect(uploadPending(me, `${other}/avatar-1.gif`)).rejects.toThrow();
    expect(await asUser(db, me, `select name from storage.objects where bucket_id = 'media-pending'`)).toEqual([]);
    expect(await asUser(db, me, `delete from storage.objects where bucket_id = 'media-pending' returning name`)).toEqual([]);
  });

  test("players can't put files in the public banners bucket", async () => {
    await expect(
      asUser(db, me, `insert into storage.objects (bucket_id, name, owner) values ('banners', $1, $2)`, [`${me}/banner-1.gif`, me]),
    ).rejects.toThrow();
  });

  test("the review table is closed to the browser", async () => {
    await expect(asUser(db, me, `select * from private.media_reviews`)).rejects.toThrow();
  });
});

describe("submit_media", () => {
  test("opens a pending review the owner can see as pending", async () => {
    const { id } = await pending(me, "banner");
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(await myPlayer(me)).toMatchObject({ banner_path: null, banner_review: "pending", avatar_review: null });
    expect(await myPlayer(other)).toMatchObject({ banner_review: null });
  });

  test("checks kind, type, path and that the file exists", async () => {
    await uploadPending(me, `${me}/avatar-1.gif`);
    await expect(submit(me, "cover", `${me}/avatar-1.gif`)).rejects.toThrow("media_invalid_kind");
    await expect(submit(me, "avatar", `${me}/avatar-1.gif`, "image/svg+xml")).rejects.toThrow("media_wrong_type");
    await expect(submit(me, "banner", `${me}/avatar-1.gif`)).rejects.toThrow("media_path_invalid");
    await expect(submit(me, "avatar", `${other}/avatar-1.gif`)).rejects.toThrow("media_path_invalid");
    await expect(submit(me, "avatar", `${me}/../${other}/avatar-1.gif`)).rejects.toThrow("media_path_invalid");
    await expect(submit(me, "avatar", `${me}/avatar-2.gif`)).rejects.toThrow("media_missing");
  });

  test("a newer upload replaces a pending one, which can then never go live", async () => {
    const first = await pending(me, "avatar", 1);
    const second = await pending(me, "avatar", 2);
    await expect(finish(first.id, "approved", `${me}/avatar-9.gif`)).rejects.toThrow("review_not_pending");
    const done = await finish(second.id, "approved", `${me}/avatar-10.gif`);
    expect(done).toEqual({ user_id: me, kind: "avatar", remove: [second.path, first.path] });
    expect((await myPlayer(me)).avatar_path).toBe(`${me}/avatar-10.gif`);
  });

  test("three rejections in a day block new uploads", async () => {
    for (let n = 1; n <= 3; n++) {
      const { id } = await pending(me, "banner", n);
      await finish(id, "rejected", null, "sexual");
    }
    expect((await myPlayer(me)).banner_review).toBe("rejected");
    await uploadPending(me, `${me}/banner-4.gif`);
    await expect(submit(me, "banner", `${me}/banner-4.gif`)).rejects.toThrow("media_blocked");
    await db.query(`update private.media_reviews set decided_at = now() - interval '25 hours'`);
    expect(await submit(me, "banner", `${me}/banner-4.gif`)).toBeTruthy();
  });

  test("needs a signed-in player", async () => {
    await expect(asUser(db, null, `select public.submit_media('avatar', 'x/avatar-1.gif', 'image/gif')`)).rejects.toThrow();
  });
});

describe("media_review_finish", () => {
  test("approving points the profile at the public copy", async () => {
    const { id, path } = await pending(me, "banner");
    expect(await finish(id, "approved", `${me}/banner-77.gif`)).toEqual({ user_id: me, kind: "banner", remove: [path] });
    expect(await myPlayer(me)).toMatchObject({ banner_path: `${me}/banner-77.gif`, banner_review: null });
    const pub = await db.query(`select banner_path from public.profiles where id = $1`, [me]);
    expect(pub.rows[0]).toEqual({ banner_path: `${me}/banner-77.gif` });
  });

  test("an approved path has to be in the owner's folder and match the kind", async () => {
    const { id } = await pending(me, "avatar");
    await expect(finish(id, "approved", `${other}/avatar-1.gif`)).rejects.toThrow("media_path_invalid");
    await expect(finish(id, "approved", `${me}/banner-1.gif`)).rejects.toThrow("media_path_invalid");
    await expect(finish(id, "approved", null)).rejects.toThrow("media_path_invalid");
  });

  test("rejecting leaves the profile alone and can't be decided twice", async () => {
    await db.query(`update profiles set avatar_path = $2 where id = $1`, [me, `${me}/avatar-0.webp`]);
    const { id } = await pending(me, "avatar");
    await finish(id, "rejected", null, "violence/graphic");
    expect(await myPlayer(me)).toMatchObject({ avatar_path: `${me}/avatar-0.webp`, avatar_review: "rejected" });
    await expect(finish(id, "approved", `${me}/avatar-2.gif`)).rejects.toThrow("review_not_pending");
  });

  test("players can't call the server-only functions", async () => {
    const { id } = await pending(me, "avatar");
    await expect(rpc(db, me, "media_review_finish", [id, "approved", `${me}/avatar-1.gif`, null, {}, "auto"])).rejects.toThrow();
    await expect(rpc(db, me, "media_review_load", [id])).rejects.toThrow();
    await expect(rpc(db, me, "media_reviews_pending", [10])).rejects.toThrow();
  });

  test("load and the pending queue, for the Edge Function and a reviewer", async () => {
    const { id, path } = await pending(me, "avatar");
    expect(await asService(`select public.media_review_load($1) as v`, [id])).toEqual({
      id,
      user_id: me,
      kind: "avatar",
      pending_path: path,
      mime: "image/gif",
      status: "pending",
    });
    const queue = await asService<{ id: string; username: string }[]>(`select public.media_reviews_pending(10) as v`);
    expect(queue).toHaveLength(1);
    expect(queue![0]).toMatchObject({ id, username: "eliam", kind: "avatar" });
  });
});

describe("clear_profile_media", () => {
  test("goes back to the default and drops a pending upload of that kind", async () => {
    await db.query(`update profiles set banner_path = $2 where id = $1`, [me, `${me}/banner-0.gif`]);
    const { id } = await pending(me, "banner");
    await rpc(db, me, "clear_profile_media", ["banner"]);
    expect(await myPlayer(me)).toMatchObject({ banner_path: null, banner_review: null });
    await expect(finish(id, "approved", `${me}/banner-5.gif`)).rejects.toThrow("review_not_pending");
  });

  test("leaves the other kind alone", async () => {
    await db.query(`update profiles set banner_path = $2, avatar_path = $3 where id = $1`, [me, `${me}/banner-0.gif`, `${me}/avatar-0.gif`]);
    await rpc(db, me, "clear_profile_media", ["avatar"]);
    expect(await myPlayer(me)).toMatchObject({ avatar_path: null, banner_path: `${me}/banner-0.gif` });
  });
});
