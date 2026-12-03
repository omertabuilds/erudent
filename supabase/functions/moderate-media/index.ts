/**
 * Deno adapter for the moderate-media Edge Function. The logic and its tests are in handler.ts.
 * tsc and eslint skip it, because it needs Deno's globals.
 *
 * Needs supabase/migrations/20261203120000_moderated_media.sql applied first.
 *
 * Secrets (supabase secrets set …):
 *   OPENAI_API_KEY        The moderation model (omni-moderation-latest, free). Without it every upload
 *                         waits for a person.
 *   MEDIA_REVIEW_SECRET   16+ characters. Lets a reviewer list the queue and approve or reject by hand.
 *
 * Deploy: supabase functions deploy moderate-media
 */

import { createClient } from "@supabase/supabase-js";
import { handleModerateMedia, ModerationUnavailable, type MediaDeps, type MediaKind } from "./handler.ts";

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, x-client-info, apikey, content-type, x-review-secret",
  "access-control-allow-methods": "POST, OPTIONS",
};

const PENDING = "media-pending";
const BUCKET: Record<MediaKind, string> = { avatar: "avatars", banner: "banners" };
const PAGE = 100;

function env(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

function createDeps(): MediaDeps {
  const sb = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const openaiKey = Deno.env.get("OPENAI_API_KEY") ?? null;

  return {
    async getUserId(jwt) {
      const { data } = await sb.auth.getUser(jwt);
      return data.user?.id ?? null;
    },
    async loadReview(id) {
      const { data, error } = await sb.rpc("media_review_load", { p_id: id });
      if (error) throw new Error(error.message);
      return data;
    },
    async download(path) {
      const { data, error } = await sb.storage.from(PENDING).download(path);
      if (error || !data) throw new Error(error?.message ?? "download_failed");
      return new Uint8Array(await data.arrayBuffer());
    },
    async moderate(frame) {
      if (!openaiKey) throw new ModerationUnavailable("no_key");
      let res: Response;
      try {
        res = await fetch("https://api.openai.com/v1/moderations", {
          method: "POST",
          headers: { authorization: `Bearer ${openaiKey}`, "content-type": "application/json" },
          body: JSON.stringify({
            model: "omni-moderation-latest",
            input: [{ type: "image_url", image_url: { url: `data:${frame.mime};base64,${frame.base64}` } }],
          }),
        });
      } catch {
        throw new ModerationUnavailable("network");
      }
      if (!res.ok) throw new ModerationUnavailable(`http_${res.status}`);
      const body = await res.json();
      const r = body?.results?.[0];
      if (!r || typeof r.category_scores !== "object") throw new ModerationUnavailable("bad_response");
      return { flagged: !!r.flagged, scores: r.category_scores };
    },
    async publish(kind, path, bytes, mime) {
      const { error } = await sb.storage
        .from(BUCKET[kind])
        .upload(path, bytes, { contentType: mime, cacheControl: "31536000", upsert: false });
      if (error) throw new Error(error.message);
    },
    async unpublish(kind, path) {
      await sb.storage.from(BUCKET[kind]).remove([path]);
    },
    async finish({ id, status, publicPath, reason, scores, by }) {
      const { data, error } = await sb.rpc("media_review_finish", {
        p_id: id,
        p_status: status,
        p_public_path: publicPath,
        p_reason: reason,
        p_scores: scores,
        p_by: by,
      });
      if (error) throw new Error(error.message);
      return { remove: data.remove ?? [] };
    },
    async removePending(paths) {
      for (let i = 0; i < paths.length; i += PAGE) await sb.storage.from(PENDING).remove(paths.slice(i, i + PAGE));
    },
    async sweep(kind, userId, keep) {
      const bucket = sb.storage.from(BUCKET[kind]);
      // The profile's current file, read now: a concurrent approval may have moved it on.
      const { data: p } = await sb.from("profiles").select("avatar_path, banner_path").eq("id", userId).maybeSingle();
      const current = (kind === "avatar" ? p?.avatar_path : p?.banner_path) ?? keep;
      const stale: string[] = [];
      for (let offset = 0; ; offset += PAGE) {
        const { data, error } = await bucket.list(userId, { limit: PAGE, offset, sortBy: { column: "name", order: "asc" } });
        if (error || !data) break;
        for (const f of data) {
          const path = `${userId}/${f.name}`;
          if (f.id && path !== current && path !== keep) stale.push(path);
        }
        if (data.length < PAGE) break;
      }
      for (let i = 0; i < stale.length; i += PAGE) await bucket.remove(stale.slice(i, i + PAGE));
    },
    async pendingQueue() {
      const { data, error } = await sb.rpc("media_reviews_pending", { p_limit: 50 });
      if (error) throw new Error(error.message);
      return data ?? [];
    },
    async previewUrl(path) {
      const { data } = await sb.storage.from(PENDING).createSignedUrl(path, 600);
      return data?.signedUrl ?? null;
    },
    reviewSecret: Deno.env.get("MEDIA_REVIEW_SECRET") ?? null,
    now: () => Date.now(),
  };
}

// Made on the first request, so a missing variable is a 500 and not a crash at boot.
let deps: MediaDeps | undefined;

async function respond(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { status: 204 });
  try {
    deps ??= createDeps();
    return await handleModerateMedia(req, deps);
  } catch {
    return Response.json({ error: "internal" }, { status: 500 });
  }
}

Deno.serve(async (req) => {
  const res = await respond(req);
  for (const [name, value] of Object.entries(CORS)) res.headers.set(name, value);
  return res;
});
