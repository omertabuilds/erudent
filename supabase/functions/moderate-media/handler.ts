/**
 * moderate-media: decides whether an uploaded picture or banner may go public.
 * All the logic lives here, with storage, the database and the model passed in, so it runs in
 * Deno and in the tests. index.ts is the Deno adapter.
 *
 * POST, as the player who uploaded it (Authorization: Bearer <their token>):
 *   { "review_id": "<uuid>" }
 *   → 200 { status: "approved", path } | { status: "rejected", reason } | { status: "pending" }
 *   pending = the check couldn't run (no key, provider down). A person decides later.
 *   Before the model sees anything, the file's magic bytes must match its declared type
 *   (else rejected "signature_mismatch"), and APNG / animated WebP are rejected "animated".
 *
 * POST, as a reviewer (header x-review-secret = MEDIA_REVIEW_SECRET):
 *   { "list": true }                                       → { reviews: [...pending, each with a 10-minute preview URL] }
 *   { "review_id": "<uuid>", "decision": "approve" | "reject", "reason"?: "…" }
 */

import { assertStaticMedia, framesFor, MediaShapeError, type FrameImage } from "@/lib/media-frames";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MAX_BODY_BYTES = 4 * 1024;
const MAX_REASON = 200;

export type MediaKind = "avatar" | "banner";

export type MediaReview = {
  id: string;
  user_id: string;
  kind: MediaKind;
  pending_path: string;
  mime: string;
  status: "pending" | "approved" | "rejected" | "superseded";
};

/** One frame's result from the moderation model: category → probability 0–1. */
export type FrameVerdict = { flagged: boolean; scores: Record<string, number> };

/** Thrown by `moderate` when the check can't run at all. The review stays pending. */
export class ModerationUnavailable extends Error {}

export type MediaDeps = {
  getUserId(jwt: string): Promise<string | null>;
  loadReview(id: string): Promise<MediaReview | null>;
  download(pendingPath: string): Promise<Uint8Array>;
  /** Frames to check. Defaults to framesFor (lib/media-frames). */
  frames?(bytes: Uint8Array, mime: string): FrameImage[];
  moderate(frame: FrameImage): Promise<FrameVerdict>;
  /** Copy the file into the public bucket for `kind` at `publicPath`. */
  publish(kind: MediaKind, publicPath: string, bytes: Uint8Array, mime: string): Promise<void>;
  /** Take a just-published file back down (the review was decided elsewhere meanwhile). */
  unpublish(kind: MediaKind, publicPath: string): Promise<void>;
  finish(a: {
    id: string;
    status: "approved" | "rejected";
    publicPath: string | null;
    reason: string | null;
    scores: Record<string, number>;
    by: "auto" | "staff";
  }): Promise<{ remove: string[] }>;
  /** Delete files from media-pending. Best effort. */
  removePending(paths: string[]): Promise<void>;
  /** Delete everything in the owner's public folder for `kind` except `keep`. Best effort. */
  sweep(kind: MediaKind, userId: string, keep: string): Promise<void>;
  pendingQueue(): Promise<{ id: string; pending_path: string }[]>;
  previewUrl(pendingPath: string): Promise<string | null>;
  /** MEDIA_REVIEW_SECRET, or null when reviewers aren't set up. */
  reviewSecret: string | null;
  now(): number;
};

/**
 * The bar for a site where players are 13 and up. A frame fails if the model flags it, or if any
 * category scores at or over its line here. Image models score sexual, violence and self-harm;
 * the rest are kept in case a provider adds them.
 */
export const THRESHOLDS: Record<string, number> = {
  sexual: 0.15,
  "sexual/minors": 0.01,
  violence: 0.5,
  "violence/graphic": 0.25,
  "self-harm": 0.2,
  "self-harm/intent": 0.2,
  "self-harm/instructions": 0.2,
  hate: 0.3,
  "hate/threatening": 0.2,
  harassment: 0.5,
  "harassment/threatening": 0.3,
  illicit: 0.5,
  "illicit/violent": 0.3,
};

/** The highest score per category across frames, and the category that fails it (null = clean). */
export function judge(verdicts: FrameVerdict[]): { reason: string | null; scores: Record<string, number> } {
  const scores: Record<string, number> = {};
  for (const v of verdicts) for (const [k, n] of Object.entries(v.scores)) scores[k] = Math.max(scores[k] ?? 0, n);
  let worst: { k: string; over: number } | null = null;
  for (const [k, n] of Object.entries(scores)) {
    const line = THRESHOLDS[k];
    if (line === undefined || n < line) continue;
    const over = n / line;
    if (!worst || over > worst.over) worst = { k, over };
  }
  if (worst) return { reason: worst.k, scores };
  if (verdicts.some((v) => v.flagged)) return { reason: "flagged", scores };
  return { reason: null, scores };
}

const EXT: Record<string, string> = { "image/gif": "gif", "image/webp": "webp", "image/png": "png", "image/jpeg": "jpg" };

function json(body: unknown, status = 200) {
  return Response.json(body, { status });
}

async function readBody(req: Request): Promise<Record<string, unknown> | null> {
  const text = await req.text();
  if (text.length > MAX_BODY_BYTES) return null;
  try {
    const v = JSON.parse(text);
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

/** Run frames through the model, 4 at a time. */
async function checkFrames(frames: FrameImage[], deps: MediaDeps) {
  const out: FrameVerdict[] = [];
  for (let i = 0; i < frames.length; i += 4) out.push(...(await Promise.all(frames.slice(i, i + 4).map((f) => deps.moderate(f)))));
  return out;
}

async function decide(
  review: MediaReview,
  status: "approved" | "rejected",
  reason: string | null,
  scores: Record<string, number>,
  by: "auto" | "staff",
  bytes: Uint8Array | null,
  deps: MediaDeps,
) {
  let publicPath: string | null = null;
  if (status === "approved") {
    const data = bytes ?? (await deps.download(review.pending_path));
    publicPath = `${review.user_id}/${review.kind}-${deps.now()}.${EXT[review.mime] ?? "img"}`;
    await deps.publish(review.kind, publicPath, data, review.mime);
  }
  let remove: string[];
  try {
    ({ remove } = await deps.finish({ id: review.id, status, publicPath, reason, scores, by }));
  } catch (e) {
    // A newer upload or a removal got there first: this one never goes live.
    if (publicPath) await deps.unpublish(review.kind, publicPath).catch(() => {});
    if (e instanceof Error && e.message.includes("review_not_pending")) return { status: "superseded" as const };
    throw e;
  }
  await deps.removePending(remove).catch(() => {});
  if (publicPath) await deps.sweep(review.kind, review.user_id, publicPath).catch(() => {});
  return status === "approved" ? { status, path: publicPath } : { status, reason };
}

/**
 * Compare two strings byte by byte (UTF-8) in time that depends only on the
 * longer length: no early exit on a mismatch or on differing lengths.
 */
export function constantTimeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  const len = Math.max(ab.length, bb.length);
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < len; i++) diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  return diff === 0;
}

/** 409 when the review was decided or replaced while this request ran. */
const reply = (r: Awaited<ReturnType<typeof decide>>) => json(r, r.status === "superseded" ? 409 : 200);

export async function handleModerateMedia(req: Request, deps: MediaDeps): Promise<Response> {
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  const body = await readBody(req);
  if (!body) return json({ error: "bad_request" }, 400);

  const secret = req.headers.get("x-review-secret");
  const staff = secret !== null && deps.reviewSecret !== null && deps.reviewSecret.length >= 16 && constantTimeEqual(secret, deps.reviewSecret);
  if (secret !== null && !staff) return json({ error: "forbidden" }, 403);

  if (staff && body.list === true) {
    const queue = await deps.pendingQueue();
    const reviews = await Promise.all(queue.map(async (r) => ({ ...r, preview: await deps.previewUrl(r.pending_path) })));
    return json({ reviews });
  }

  const id = typeof body.review_id === "string" ? body.review_id : "";
  if (!UUID.test(id)) return json({ error: "bad_request" }, 400);

  let userId: string | null = null;
  if (!staff) {
    const auth = req.headers.get("authorization") ?? "";
    const jwt = auth.startsWith("Bearer ") ? auth.slice(7) : "";
    userId = jwt ? await deps.getUserId(jwt) : null;
    if (!userId) return json({ error: "not_signed_in" }, 401);
  }

  const review = await deps.loadReview(id);
  if (!review || (!staff && review.user_id !== userId)) return json({ error: "review_not_found" }, 404);
  if (review.status !== "pending") return json({ status: review.status }, 409);

  if (staff) {
    const d = body.decision;
    if (d !== "approve" && d !== "reject") return json({ error: "bad_request" }, 400);
    const reason = typeof body.reason === "string" ? body.reason.slice(0, MAX_REASON) : d === "reject" ? "staff" : null;
    return reply(await decide(review, d === "approve" ? "approved" : "rejected", reason, {}, "staff", null, deps));
  }

  const bytes = await deps.download(review.pending_path);
  let frames: FrameImage[];
  try {
    assertStaticMedia(bytes, review.mime);
    frames = (deps.frames ?? framesFor)(bytes, review.mime);
  } catch (e) {
    if (e instanceof MediaShapeError) return reply(await decide(review, "rejected", e.message, {}, "auto", null, deps));
    throw e;
  }

  let verdicts: FrameVerdict[];
  try {
    verdicts = await checkFrames(frames, deps);
  } catch (e) {
    if (e instanceof ModerationUnavailable) return json({ status: "pending" }, 202);
    throw e;
  }

  const { reason, scores } = judge(verdicts);
  return reply(await decide(review, reason ? "rejected" : "approved", reason, scores, "auto", bytes, deps));
}
