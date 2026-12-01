import type { SupabaseClient } from "@supabase/supabase-js";
import type { SprintPreset, SprintRunStatus } from "@/lib/erudent";
import { validateSprintSettings, type SprintSettings } from "@/lib/sprint";
import { cleanPace, type KeyPress } from "@/lib/sprint-run";

/** The only file that calls the Sprint backend. */

export type SprintStart = { runId: string; seed: string; settings: SprintSettings; startedAt: string };
export type SprintPayload = {
  runId: string;
  keylog: KeyPress[];
  clientMeta: { tabSwitches: number; pasteAttempts: number; userAgent: string };
};
export type SprintResult = { score: number; status: string; reason?: string; isPB: boolean };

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

/* History. Direct reads of the player's own sprint_runs (RLS); these can move to the erudent.ts wrappers later. */

export type SprintHistoryRun = { id: string; date: string; score: number; preset: SprintPreset; status: SprintRunStatus };
export type SprintHistoryPage = { runs: SprintHistoryRun[]; hasMore: boolean };
export type SprintStats = { pb: number | null; last10Avg: number | null; total: number };

/** Runs on one page of the history list. */
export const HISTORY_PAGE_SIZE = 20;
/** Runs on the score chart. */
export const TREND_RUNS = 50;

const RUN_COLUMNS = "id, score, preset, status, started_at"; // never the keylog or seed
type RunRow = Omit<SprintHistoryRun, "date"> & { started_at: string };

function rowsOf<T>({ data, error }: { data: unknown; error: { message: string } | null }): T[] {
  if (error) throw new Error(error.message);
  if (!Array.isArray(data)) throw new Error("bad_sprint_response");
  return data as T[];
}

const toRun = ({ id, score, preset, status, started_at }: RunRow): SprintHistoryRun => ({
  id,
  date: started_at,
  score,
  preset,
  status,
});

/** Signed in. One page of the player's runs, newest first. `page` is 0-based. */
export async function sprintHistory(sb: SupabaseClient, { page }: { page: number }): Promise<SprintHistoryPage> {
  const from = page * HISTORY_PAGE_SIZE;
  const rows = rowsOf<RunRow>(
    await sb
      .from("sprint_runs")
      .select(RUN_COLUMNS)
      .order("started_at", { ascending: false })
      .order("id", { ascending: false })
      .range(from, from + HISTORY_PAGE_SIZE), // one extra row says whether there's a next page
  );
  return { runs: rows.slice(0, HISTORY_PAGE_SIZE).map(toRun), hasMore: rows.length > HISTORY_PAGE_SIZE };
}

/** Signed in. The latest verified standard runs, newest first. */
export async function sprintTrend(sb: SupabaseClient): Promise<SprintHistoryRun[]> {
  return rowsOf<RunRow>(
    await sb
      .from("sprint_runs")
      .select(RUN_COLUMNS)
      .eq("status", "verified")
      .eq("preset", "zetamac")
      .order("started_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(TREND_RUNS),
  ).map(toRun);
}

/** Signed in. Best score, mean of the latest ten and number of verified standard runs. */
export async function sprintStats(sb: SupabaseClient): Promise<SprintStats> {
  const [best, latest, all] = await Promise.all([
    sb
      .from("sprint_runs")
      .select("score")
      .eq("status", "verified")
      .eq("preset", "zetamac")
      .order("score", { ascending: false })
      .limit(1),
    sb
      .from("sprint_runs")
      .select("score")
      .eq("status", "verified")
      .eq("preset", "zetamac")
      .order("started_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(10),
    sb
      .from("sprint_runs")
      .select("id", { count: "exact", head: true })
      .eq("status", "verified")
      .eq("preset", "zetamac"),
  ]);
  const top = rowsOf<{ score: number }>(best);
  const last10 = rowsOf<{ score: number }>(latest);
  if (all.error) throw new Error(all.error.message);
  if (typeof all.count !== "number") throw new Error("bad_sprint_response");
  return {
    pb: top.length ? top[0].score : null,
    last10Avg: last10.length ? last10.reduce((sum, r) => sum + r.score, 0) / last10.length : null,
    total: all.count,
  };
}
