import type { SupabaseClient } from "@supabase/supabase-js";
import { api, mediaUrl, type MediaKind } from "@/lib/erudent";

/**
 * Profile pictures and banners, in the browser. Nothing goes public from here:
 *   1. A still is center-cropped and re-encoded as WebP (picture 256×256, banner 1500×500), so it's
 *      small and has no camera metadata. A GIF is sent as it is, so it stays animated.
 *   2. It's uploaded to the private media-pending bucket and submit_media opens a review.
 *   3. The moderate-media Edge Function checks it (every sampled frame of a GIF) and, if it passes,
 *      publishes it. Its answer comes back here: approved, rejected, or pending (a person decides).
 * Errors are thrown as codes friendlyError() knows (media_*).
 */

export type { MediaKind };

export const MEDIA_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"] as const;
export const MEDIA_ACCEPT = MEDIA_TYPES.join(",");
/** What a GIF may weigh: it's stored as uploaded. Stills are re-encoded far smaller. */
export const GIF_MAX_BYTES: Record<MediaKind, number> = { avatar: 4 * 1024 * 1024, banner: 8 * 1024 * 1024 };
/** The source file for a still, before it's shrunk. */
const MAX_SOURCE_BYTES = 15 * 1024 * 1024;
/** The server refuses bigger GIFs; say so before uploading. */
const MAX_GIF_SIDE = 2048;
const STILL_SIZE: Record<MediaKind, { w: number; h: number }> = { avatar: { w: 256, h: 256 }, banner: { w: 1500, h: 500 } };
const BUCKET: Record<MediaKind, string> = { avatar: "avatars", banner: "banners" };
/** Storage lists at most this many names per call. */
const PAGE = 100;

export type MediaResult =
  | { status: "approved"; path: string; url: string }
  | { status: "rejected"; reason: string }
  | { status: "pending" };

type Prepared = { blob: Blob; mime: string; ext: string };

async function bitmap(file: Blob, code: string) {
  try {
    return await createImageBitmap(file);
  } catch {
    throw new Error(code);
  }
}

/** A still, cropped to fill `kind`'s box (cover), as WebP. Or a GIF, checked and left alone. */
export async function prepareMedia(kind: MediaKind, file: File): Promise<Prepared> {
  if (!(MEDIA_TYPES as readonly string[]).includes(file.type)) throw new Error("media_wrong_type");

  if (file.type === "image/gif") {
    if (file.size > GIF_MAX_BYTES[kind]) throw new Error(kind === "avatar" ? "media_gif_too_big_avatar" : "media_gif_too_big_banner");
    const img = await bitmap(file, "media_unreadable");
    const big = img.width > MAX_GIF_SIDE || img.height > MAX_GIF_SIDE;
    img.close();
    if (big) throw new Error("media_gif_too_large");
    return { blob: file, mime: "image/gif", ext: "gif" };
  }

  if (file.size > MAX_SOURCE_BYTES) throw new Error("media_too_big");
  const img = await bitmap(file, "media_unreadable");
  const { w, h } = STILL_SIZE[kind];
  const scale = Math.max(w / img.width, h / img.height);
  const sw = w / scale;
  const sh = h / scale;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("media_unreadable");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, (img.width - sw) / 2, (img.height - sh) / 2, sw, sh, 0, 0, w, h);
  img.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", 0.86));
  if (!blob) throw new Error("media_unreadable");
  // Browsers that can't encode WebP hand back a PNG; that's still an allowed type.
  return blob.type === "image/webp" ? { blob, mime: "image/webp", ext: "webp" } : { blob, mime: "image/png", ext: "png" };
}

/** Read the function's JSON answer, whether it came back as data or as an HTTP error (409). */
async function answerOf(data: unknown, error: unknown): Promise<Record<string, unknown> | null> {
  if (!error) return data && typeof data === "object" ? (data as Record<string, unknown>) : null;
  const ctx = (error as { context?: unknown }).context;
  if (ctx instanceof Response) {
    try {
      return await ctx.json();
    } catch {
      return null;
    }
  }
  return null;
}

/** Upload an already-prepared file, open its review and ask for the check. */
export async function submitMedia(sb: SupabaseClient, uid: string, kind: MediaKind, file: Prepared): Promise<MediaResult> {
  const path = `${uid}/${kind}-${Date.now()}.${file.ext}`;
  const { error: upErr } = await sb.storage
    .from("media-pending")
    .upload(path, file.blob, { contentType: file.mime, cacheControl: "60", upsert: false });
  if (upErr) throw new Error(upErr.message || "media_upload_failed");

  const id = await api.submitMedia(sb, kind, path, file.mime);

  const { data, error } = await sb.functions.invoke("moderate-media", { body: { review_id: id } });
  const answer = await answerOf(data, error);
  if (answer?.status === "approved" && typeof answer.path === "string") {
    return { status: "approved", path: answer.path, url: mediaUrl(sb, kind, answer.path)! };
  }
  if (answer?.status === "rejected") return { status: "rejected", reason: String(answer.reason ?? "") };
  if (answer?.status === "superseded") throw new Error("media_superseded");
  // Pending, or the check couldn't be reached: the review is saved, so a person will see it.
  return { status: "pending" };
}

/** Prepare, upload and check a new picture or banner. */
export async function uploadMedia(sb: SupabaseClient, uid: string, kind: MediaKind, file: File) {
  return submitMedia(sb, uid, kind, await prepareMedia(kind, file));
}

/**
 * Delete every file in <bucket>/<uid>/ except the profile's current one for `kind`.
 * "Current" is read from the server at sweep time, so a file another tab just set stays.
 * Best effort: a failed sweep never fails the change it follows. Returns the paths it removed.
 */
export async function sweepMediaFolder(sb: SupabaseClient, uid: string, kind: MediaKind): Promise<string[]> {
  try {
    const me = await api.myPlayer(sb);
    const keep = (kind === "avatar" ? me?.avatar_path : me?.banner_path) ?? null;
    const bucket = sb.storage.from(BUCKET[kind]);
    const stale: string[] = [];
    for (let offset = 0; ; offset += PAGE) {
      const { data, error } = await bucket.list(uid, { limit: PAGE, offset, sortBy: { column: "name", order: "asc" } });
      if (error || !data) break;
      for (const f of data) {
        const path = `${uid}/${f.name}`;
        // list() also returns folder placeholders (no id); only files go.
        if (f.id && path !== keep) stale.push(path);
      }
      if (data.length < PAGE) break;
    }
    for (let i = 0; i < stale.length; i += PAGE) await bucket.remove(stale.slice(i, i + PAGE));
    return stale;
  } catch {
    return [];
  }
}

/** Back to the initial-letter picture or the rank banner. Drops a pending upload too. */
export async function removeMedia(sb: SupabaseClient, uid: string, kind: MediaKind) {
  await api.clearProfileMedia(sb, kind);
  await sweepMediaFolder(sb, uid, kind);
}
