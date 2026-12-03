import { beforeEach, describe, expect, test } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { removeMedia, submitMedia, sweepMediaFolder } from "@/lib/media";

// The browser side of pictures and banners: upload to media-pending → submit_media → moderate-media,
// and clearing + sweeping. Storage, RPCs and the function are stand-ins; the database rules are tested
// in tests/db/media, the function in tests/moderate-media.

const ME = "11111111-1111-1111-1111-111111111111";
const OTHER = "22222222-2222-2222-2222-222222222222";

let files: Map<string, Set<string>>; // bucket → paths
let profile: { avatar_path: string | null; banner_path: string | null };
let listFails: boolean;
let listCalls: string[];
let rpcCalls: { fn: string; args: unknown }[];
let fnAnswer: () => { data: unknown; error: unknown };

const bucketFiles = (b: string) => files.get(b) ?? files.set(b, new Set()).get(b)!;
const inFolder = (bucket: string, uid: string) => [...bucketFiles(bucket)].filter((p) => p.startsWith(`${uid}/`)).sort();

const sb = {
  rpc: async (fn: string, args?: Record<string, unknown>) => {
    rpcCalls.push({ fn, args });
    if (fn === "my_player") return { data: [{ id: ME, ...profile }], error: null };
    if (fn === "submit_media") return { data: "review-1", error: null };
    if (fn === "clear_profile_media") {
      if (args?.p_kind === "avatar") profile.avatar_path = null;
      else profile.banner_path = null;
      return { data: null, error: null };
    }
    return { data: null, error: { message: `unexpected rpc ${fn}` } };
  },
  functions: { invoke: async () => fnAnswer() },
  storage: {
    from: (bucket: string) => ({
      getPublicUrl: (p: string) => ({ data: { publicUrl: `https://cdn.test/${bucket}/${p}` } }),
      upload: async (p: string) => {
        bucketFiles(bucket).add(p);
        return { error: null };
      },
      remove: async (paths: string[]) => {
        paths.forEach((p) => bucketFiles(bucket).delete(p));
        return { error: null };
      },
      list: async (prefix: string, opts: { limit: number; offset: number }) => {
        listCalls.push(`${bucket}:${prefix}`);
        if (listFails) return { data: null, error: { message: "boom" } };
        const names = [...bucketFiles(bucket)]
          .filter((p) => p.startsWith(`${prefix}/`))
          .map((p) => p.slice(prefix.length + 1))
          .sort();
        return { data: names.slice(opts.offset, opts.offset + opts.limit).map((name) => ({ name, id: `id-${name}` })), error: null };
      },
    }),
  },
} as unknown as SupabaseClient;

const gif = () => ({ blob: new Blob(["GIF89a"], { type: "image/gif" }), mime: "image/gif", ext: "gif" });

beforeEach(() => {
  files = new Map();
  profile = { avatar_path: null, banner_path: null };
  listFails = false;
  listCalls = [];
  rpcCalls = [];
  fnAnswer = () => ({ data: { status: "approved", path: `${ME}/banner-9.gif` }, error: null });
});

describe("submitMedia", () => {
  test("uploads to media-pending in your folder, opens a review and returns the public banner", async () => {
    const r = await submitMedia(sb, ME, "banner", gif());
    expect(r).toEqual({ status: "approved", path: `${ME}/banner-9.gif`, url: `https://cdn.test/banners/${ME}/banner-9.gif` });
    const [pending] = inFolder("media-pending", ME);
    expect(pending).toMatch(new RegExp(`^${ME}/banner-\\d+\\.gif$`));
    expect(rpcCalls).toContainEqual({ fn: "submit_media", args: { p_kind: "banner", p_path: pending, p_mime: "image/gif" } });
  });

  test("passes on a rejection and its reason", async () => {
    fnAnswer = () => ({ data: { status: "rejected", reason: "sexual" }, error: null });
    expect(await submitMedia(sb, ME, "avatar", gif())).toEqual({ status: "rejected", reason: "sexual" });
  });

  test("pending when the check can't run, or the function can't be reached", async () => {
    fnAnswer = () => ({ data: { status: "pending" }, error: null });
    expect(await submitMedia(sb, ME, "avatar", gif())).toEqual({ status: "pending" });
    fnAnswer = () => ({ data: null, error: new Error("Failed to send a request to the Edge Function") });
    expect(await submitMedia(sb, ME, "avatar", gif())).toEqual({ status: "pending" });
  });

  test("reads a 409 answer from the error's response", async () => {
    fnAnswer = () => ({ data: null, error: { context: Response.json({ status: "superseded" }, { status: 409 }) } });
    await expect(submitMedia(sb, ME, "avatar", gif())).rejects.toThrow("media_superseded");
  });
});

describe("sweepMediaFolder", () => {
  test("removes every file except the current one, in that kind's bucket", async () => {
    ["a.gif", "b.webp", "current.gif"].forEach((n) => bucketFiles("banners").add(`${ME}/${n}`));
    bucketFiles("avatars").add(`${ME}/keep-me.webp`);
    profile.banner_path = `${ME}/current.gif`;
    await sweepMediaFolder(sb, ME, "banner");
    expect(inFolder("banners", ME)).toEqual([`${ME}/current.gif`]);
    expect(inFolder("avatars", ME)).toEqual([`${ME}/keep-me.webp`]);
  });

  test("pages through big folders", async () => {
    for (let i = 0; i < 250; i++) bucketFiles("avatars").add(`${ME}/f${String(i).padStart(3, "0")}.webp`);
    profile.avatar_path = `${ME}/f123.webp`;
    await sweepMediaFolder(sb, ME, "avatar");
    expect(inFolder("avatars", ME)).toEqual([`${ME}/f123.webp`]);
  });

  test("only looks in your own folder", async () => {
    bucketFiles("avatars").add(`${OTHER}/theirs.webp`);
    bucketFiles("avatars").add(`${ME}/old.webp`);
    await sweepMediaFolder(sb, ME, "avatar");
    expect(listCalls.every((p) => p === `avatars:${ME}`)).toBe(true);
    expect(inFolder("avatars", OTHER)).toEqual([`${OTHER}/theirs.webp`]);
    expect(inFolder("avatars", ME)).toEqual([]);
  });

  test("a failed listing is quiet and deletes nothing", async () => {
    bucketFiles("avatars").add(`${ME}/old.webp`);
    listFails = true;
    await expect(sweepMediaFolder(sb, ME, "avatar")).resolves.toEqual([]);
    expect(inFolder("avatars", ME)).toEqual([`${ME}/old.webp`]);
  });
});

describe("removeMedia", () => {
  test("clears that kind and empties its folder", async () => {
    bucketFiles("banners").add(`${ME}/banner-1.gif`);
    profile = { avatar_path: `${ME}/avatar-1.webp`, banner_path: `${ME}/banner-1.gif` };
    await removeMedia(sb, ME, "banner");
    expect(profile).toEqual({ avatar_path: `${ME}/avatar-1.webp`, banner_path: null });
    expect(inFolder("banners", ME)).toEqual([]);
  });
});
