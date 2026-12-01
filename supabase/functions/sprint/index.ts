/**
 * Deno adapter for the Sprint Edge Function. The logic and its tests are in handler.ts; this file only
 * connects it to Supabase. tsc and eslint skip it, because it needs Deno's globals.
 *
 * It calls two RPCs with service_role. Their SQL comes separately, in
 * supabase/migrations/20261130170000_sprint_start_finish.sql, and must be applied before this is deployed.
 *
 *   sprint_start(p_user, p_seed, p_settings, p_preset, p_duration_sec)     returns {id, started_at}
 *     Errors passed on: rate_limited.
 *   sprint_finish(p_user, p_run, p_status, p_score, p_reason, p_keylog,    returns {is_pb}
 *                 p_client_meta, p_answers)
 *     p_keylog is [{t_ms, key}], p_client_meta is {tab_switches, paste_attempts, user_agent} and p_answers
 *     is [{problem_index, typed_value, correct, t_ms, op, display}].
 *     Errors passed on: run_not_found, run_not_pending.
 *
 * Both trust p_user, so it only ever comes from the verified token. Any other error is a 500 "internal".
 */

import { createClient } from "@supabase/supabase-js";
import { handleSprint, type SprintDeps } from "./handler.ts";

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, x-client-info, apikey, content-type",
  "access-control-allow-methods": "POST, OPTIONS",
};

const SEED_BYTES = 16;

function env(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

function createDeps(): SprintDeps {
  const sb = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return {
    async getUserId(jwt) {
      const { data } = await sb.auth.getUser(jwt);
      return data.user?.id ?? null;
    },
    async startRun({ userId, seed, preset, settings }) {
      const { data, error } = await sb.rpc("sprint_start", {
        p_user: userId,
        p_seed: seed,
        p_settings: settings,
        p_preset: preset,
        p_duration_sec: settings.durationSec,
      });
      if (error) throw new Error(error.message);
      return { runId: data.id, startedAt: data.started_at };
    },
    async loadRun(runId) {
      const { data, error } = await sb
        .from("sprint_runs")
        .select("id, user_id, seed, settings, status, started_at")
        .eq("id", runId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return data;
    },
    async finishRun({ userId, runId, status, reason, score, answers, keylog, clientMeta }) {
      const { data, error } = await sb.rpc("sprint_finish", {
        p_user: userId,
        p_run: runId,
        p_status: status,
        p_score: score,
        p_reason: reason,
        p_keylog: keylog,
        p_client_meta: clientMeta,
        p_answers: answers,
      });
      if (error) throw new Error(error.message);
      return { isPB: data.is_pb };
    },
    now: () => Date.now(),
    randomSeed() {
      const bytes = crypto.getRandomValues(new Uint8Array(SEED_BYTES));
      return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    },
  };
}

// Made on the first request, so a missing variable is a 500 and not a crash at boot.
let deps: SprintDeps | undefined;

async function respond(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { status: 204 });
  try {
    deps ??= createDeps();
    return await handleSprint(req, deps);
  } catch {
    return Response.json({ error: "internal" }, { status: 500 });
  }
}

Deno.serve(async (req) => {
  const res = await respond(req);
  for (const [name, value] of Object.entries(CORS)) res.headers.set(name, value);
  return res;
});
