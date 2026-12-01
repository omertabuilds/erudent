import type { SupabaseClient } from "@supabase/supabase-js";
import type { SprintPreset } from "@/lib/erudent";
import { validateSprintSettings, type SprintSettings } from "@/lib/sprint";
import type { SprintHistoryRun } from "@/lib/sprint-history";
import { cleanPace, type KeyPress } from "@/lib/sprint-run";

/** The only file that calls the Sprint backend. */

export type SprintStart = { runId: string; seed: string; settings: SprintSettings; startedAt: string };
export type SprintPayload = {
  runId: string;
  keylog: KeyPress[];
  clientMeta: { tabSwitches: number; pasteAttempts: number; userAgent: string };
};
export type SprintResult = { score: number; status: string; reason?: string; isPB: boolean };
export type SprintStats = { pb: number | null; last10Avg: number | null };
export type SprintHistoryStats = { pb: number | null; last10Avg: number | null; total: number | null };

const isText = (v: unknown): v is string => typeof v === "string" && v !== "";
const record = (v: unknown) => (typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {});

/** The function's own error code when the response carries one, else the client's message. */
async function errorMessage(error: unknown): Promise<string> {
  const { context, message } = record(error);
  if (context instanceof Response) {
    try {
      const body = record(await context.json());
      if (isText(body.error)) return body.error;
      if (isText(body.message)) return body.message;
    } catch {
      // Not JSON, or already read: use the message.
    }
  }
  return isText(message) ? message : String(error);
}

async function invoke(sb: SupabaseClient, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const { data, error } = await sb.functions.invoke("sprint", { body });
  if (error) throw new Error(await errorMessage(error));
  return record(data);
}

/** Signed in. Opens a run on the server, which picks the seed. */
export async function startSprint(
  sb: SupabaseClient,
  { preset, settings }: { preset: SprintPreset; settings?: SprintSettings },
): Promise<SprintStart> {
  const data = await invoke(sb, { action: "start", preset, ...(settings === undefined ? {} : { settings }) });
  if (!isText(data.runId) || !isText(data.seed)) throw new Error("bad_sprint_response");
  return {
    runId: data.runId,
    seed: data.seed,
    settings: validateSprintSettings(data.settings),
    startedAt: data.startedAt as string,
  };
}

/** Signed in. The server replays the keylog; its score is the one that counts. */
export async function submitSprint(
  sb: SupabaseClient,
  { runId, keylog, clientMeta: { tabSwitches, pasteAttempts, userAgent } }: SprintPayload,
): Promise<SprintResult> {
  const data = await invoke(sb, {
    action: "submit",
    runId,
    keylog,
    clientMeta: { tabSwitches, pasteAttempts, userAgent },
  });
  const { score, status, reason, isPB } = data;
  if (typeof score !== "number" || !Number.isFinite(score) || typeof status !== "string") {
    throw new Error("bad_sprint_response");
  }
  return { score, status, isPB: isPB === true, ...(typeof reason === "string" ? { reason } : {}) };
}

/** The pace to race against, or null. Never throws: a run works without it. */
export async function sprintPace(
  sb: SupabaseClient,
  { preset, settings, against = "pb" }: { preset: SprintPreset; settings: SprintSettings; against?: string },
): Promise<number[] | null> {
  try {
    const { data, error } = await sb.rpc("sprint_pace", {
      p_preset: preset,
      p_against: against,
      p_settings: preset === "zetamac" ? null : settings,
    });
    return error ? null : cleanPace(data, settings.durationSec);
  } catch {
    return null;
  }
}

const statOf = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);

/** The player's record before this run, or null. Never throws. Only the zetamac preset has one. */
export async function sprintStats(sb: SupabaseClient, preset: SprintPreset): Promise<SprintStats | null> {
  if (preset !== "zetamac") return null;
  try {
    const { data, error } = await sb.rpc("sprint_stats", { p_preset: "zetamac" });
    if (error || typeof data !== "object" || data === null || Array.isArray(data)) return null;
    const { pb, last10Avg } = record(data);
    return { pb: statOf(record(pb).score), last10Avg: statOf(last10Avg) };
  } catch {
    return null;
  }
}

/** The signed-in player's record and run count, for the history screen, or null. Never throws. */
export async function sprintHistoryStats(sb: SupabaseClient): Promise<SprintHistoryStats | null> {
  try {
    const { data, error } = await sb.rpc("sprint_stats");
    if (error || typeof data !== "object" || data === null || Array.isArray(data)) return null;
    const { pb, last10Avg, total } = record(data);
    return { pb: statOf(pb), last10Avg: statOf(last10Avg), total: statOf(total) };
  } catch {
    return null;
  }
}

/** The signed-in player's 50 latest runs: row level security leaves only their own. Throws on an error. */
export async function sprintHistory(sb: SupabaseClient): Promise<SprintHistoryRun[]> {
  const { data, error } = await sb
    .from("sprint_runs")
    .select("id, score, preset, duration_sec, started_at, ended_at, status, reject_reason")
    .order("started_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(50);
  if (error) throw new Error(error.message);
  return data as SprintHistoryRun[];
}
