/**
 * Sprint start and submit. All the logic lives here, with the database, clock and randomness passed in,
 * so it runs in both Deno and the tests. index.ts is the Deno adapter.
 */

import { DEFAULT_SPRINT_SETTINGS, validateSprintSettings, type SprintOp, type SprintSettings } from "@/lib/sprint";
import {
  MAX_KEYLOG_EVENTS,
  MAX_USER_AGENT_CHARS,
  SprintShapeError,
  verifySprintRunWithAnswers,
  type SprintClientMeta,
  type SprintKeyEvent,
} from "@/lib/sprint-verify";

/** Larger than any honest keylog, small enough to parse safely. */
const MAX_BODY_BYTES = 512 * 1024;
/** How long after the run's end a submission may still arrive. */
const SUBMIT_LATE_MS = 30_000;
/** What we store. The verifier has its own, smaller limit. */
const MAX_STORED_USER_AGENT_CHARS = 512;

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export type SprintRunRow = {
  id: string;
  user_id: string;
  seed: string;
  settings: SprintSettings;
  status: string;
  started_at: string;
};

/** t_ms is milliseconds since the run started. */
export type SprintAnswerRow = {
  problem_index: number;
  typed_value: string;
  correct: boolean;
  t_ms: number;
  op: SprintOp;
  display: string;
};

export type SprintDeps = {
  getUserId(jwt: string): Promise<string | null>;
  startRun(a: {
    userId: string;
    seed: string;
    preset: "zetamac" | "custom";
    settings: SprintSettings;
  }): Promise<{ runId: string; startedAt: string }>;
  loadRun(runId: string): Promise<SprintRunRow | null>;
  finishRun(a: {
    userId: string;
    runId: string;
    status: "verified" | "rejected";
    reason: string | null;
    score: number;
    answers: SprintAnswerRow[];
    keylog: { t_ms: number; key: string }[];
    clientMeta: { tab_switches: number; paste_attempts: number; user_agent: string };
  }): Promise<{ isPB: boolean }>;
  /** Milliseconds since the epoch. */
  now(): number;
  randomSeed(): string;
};

const ERROR_STATUS = {
  bad_request: 400,
  invalid_settings: 400,
  not_signed_in: 401,
  run_not_found: 404,
  run_not_pending: 409,
  payload_too_large: 413,
  keylog_too_large: 413,
  rate_limited: 429,
  internal: 500,
} as const;
type ErrorCode = keyof typeof ERROR_STATUS;

/** The only dependency errors the caller may see; anything else is "internal". */
const DEP_ERRORS: readonly ErrorCode[] = ["rate_limited", "run_not_pending", "run_not_found"];

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const fail = (code: ErrorCode) => json(ERROR_STATUS[code], { error: code });

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isCount = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

function parseKeylog(raw: readonly unknown[]): SprintKeyEvent[] | null {
  const out: SprintKeyEvent[] = [];
  for (const event of raw) {
    if (!isRecord(event)) return null;
    const { t, k } = event;
    if (typeof t !== "number" || !Number.isInteger(t)) return null;
    if (typeof k !== "string" || !(k === "Backspace" || /^[0-9]$/.test(k))) return null;
    out.push({ t, k });
  }
  return out;
}

function parseClientMeta(raw: unknown): SprintClientMeta | null {
  if (!isRecord(raw)) return null;
  const { tabSwitches, pasteAttempts, userAgent } = raw;
  if (!isCount(tabSwitches) || !isCount(pasteAttempts) || typeof userAgent !== "string") return null;
  return { tabSwitches, pasteAttempts, userAgent: userAgent.slice(0, MAX_STORED_USER_AGENT_CHARS) };
}

async function start(body: Record<string, unknown>, userId: string, deps: SprintDeps): Promise<Response> {
  const { preset } = body;
  if (preset !== "zetamac" && preset !== "custom") return fail("bad_request");
  let settings = DEFAULT_SPRINT_SETTINGS;
  if (preset === "custom") {
    try {
      settings = validateSprintSettings(body.settings);
    } catch {
      return fail("invalid_settings");
    }
  }
  const seed = deps.randomSeed();
  const { runId, startedAt } = await deps.startRun({ userId, seed, preset, settings });
  return json(200, { runId, seed, settings, startedAt });
}

/** Why a run the replay verified is still rejected, or null. Throws if the stored start time is unreadable. */
function checkClock(run: SprintRunRow, keylog: readonly SprintKeyEvent[], now: number): string | null {
  const elapsed = now - Date.parse(run.started_at);
  if (!Number.isFinite(elapsed)) throw new Error("bad started_at");
  // Verified timestamps are in order, so the last key is the latest.
  if (keylog.length > 0 && keylog[keylog.length - 1].t > elapsed) return "keys_ahead_of_clock";
  if (elapsed > run.settings.durationSec * 1000 + SUBMIT_LATE_MS) return "submitted_late";
  return null;
}

function replayRun(run: SprintRunRow, keylog: SprintKeyEvent[], meta: SprintClientMeta) {
  try {
    return verifySprintRunWithAnswers({
      seed: run.seed,
      settings: run.settings,
      keylog,
      clientMeta: { ...meta, userAgent: meta.userAgent.slice(0, MAX_USER_AGENT_CHARS) },
    });
  } catch (e) {
    if (e instanceof SprintShapeError) return null;
    throw e;
  }
}

async function submit(body: Record<string, unknown>, userId: string, deps: SprintDeps): Promise<Response> {
  const { runId } = body;
  if (typeof runId !== "string" || !UUID.test(runId)) return fail("bad_request");
  if (!Array.isArray(body.keylog)) return fail("bad_request");
  if (body.keylog.length > MAX_KEYLOG_EVENTS) return fail("keylog_too_large");
  const keylog = parseKeylog(body.keylog);
  if (!keylog) return fail("bad_request");
  const meta = parseClientMeta(body.clientMeta);
  if (!meta) return fail("bad_request");

  const run = await deps.loadRun(runId);
  if (!run || run.user_id !== userId) return fail("run_not_found");
  if (run.status !== "pending") return fail("run_not_pending");

  const replayed = replayRun(run, keylog, meta);
  if (!replayed) return fail("bad_request");
  const { result, answers } = replayed;
  const { score } = result;
  const reason = result.status === "rejected" ? result.reason : checkClock(run, keylog, deps.now());
  const status = reason === null ? "verified" : "rejected";

  const finish = await deps.finishRun({
    userId,
    runId,
    status,
    reason,
    score,
    answers: answers.map(({ problem, tMs }) => ({
      problem_index: problem.index,
      typed_value: String(problem.answer),
      correct: true,
      t_ms: tMs,
      op: problem.op,
      display: problem.display,
    })),
    keylog: keylog.map(({ t, k }) => ({ t_ms: t, key: k })),
    clientMeta: {
      tab_switches: meta.tabSwitches,
      paste_attempts: meta.pasteAttempts,
      user_agent: meta.userAgent,
    },
  });
  const isPB = status === "verified" && finish.isPB === true;
  return json(200, { score, status, ...(reason === null ? {} : { reason }), isPB });
}

async function route(req: Request, deps: SprintDeps): Promise<Response> {
  if (req.method !== "POST") return fail("bad_request");

  const jwt = /^Bearer +(\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1];
  const userId = jwt ? await deps.getUserId(jwt) : null;
  if (!userId) return fail("not_signed_in");

  if (Number(req.headers.get("content-length")) > MAX_BODY_BYTES) return fail("payload_too_large");
  const text = await req.text();
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) return fail("payload_too_large");
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return fail("bad_request");
  }
  if (!isRecord(body)) return fail("bad_request");

  // "await" keeps their errors inside handleSprint's catch.
  if (body.action === "start") return await start(body, userId, deps);
  if (body.action === "submit") return await submit(body, userId, deps);
  return fail("bad_request");
}

export async function handleSprint(req: Request, deps: SprintDeps): Promise<Response> {
  try {
    return await route(req, deps);
  } catch (e) {
    const message = e instanceof Error ? e.message : "";
    return fail(DEP_ERRORS.find((code) => code === message) ?? "internal");
  }
}
