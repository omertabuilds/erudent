/**
 * Sprint: replays a keylog against its seed and returns the score plus verified/rejected. Pure: no
 * clock, randomness, DOM or Node-only APIs, so it also runs in a Supabase Edge Function. seed and
 * settings come from the server; keylog and clientMeta are untrusted. A client score is never read.
 *
 * How someone could still cheat
 *
 *   - A bot or solver that types at a human-plausible speed with human-like jitter. A bot on a fixed
 *     timer (same delay per key or per answer) is caught by the rhythm rule; one that randomizes its
 *     delays is not. Closing this fully needs server-paced problems.
 *   - Fabricating a keylog after seeing the problems: the client can generate them from the seed, and
 *     timestamps are client-reported. The follow-up's server-side start/end times limit this.
 *   - Forging clientMeta: tab switches, paste attempts and user agent are all self-reported.
 *   - Outside help: a calculator, a second device or another person.
 *   - Pacing just above the timing thresholds.
 *   - Short runs: under MIN_ANSWERS_FOR_PACE correct answers, the pace rule is skipped.
 */

import { generateSprintProblems, validateSprintSettings, type SprintProblem, type SprintSettings } from "./sprint";

/** Nobody can read, solve and type a long answer faster than a bare reaction time. */
export const MIN_LONG_ANSWER_MS = 150;
/** Short answers can be quick now and then, but not typically faster than this over a whole run. */
export const MIN_MEDIAN_SOLVE_MS = 250;
/** Fewer answers than this make the median too noisy to judge. */
export const MIN_ANSWERS_FOR_PACE = 10;
/** Late keys still in flight when the timer ends are tolerated, but never scored. */
export const SUBMIT_GRACE_MS = 10_000;
/** This many or more rejects: matches the duel rule, and one or two switches can be accidental. */
export const TAB_SWITCH_LIMIT = 3;
/** Over 8 keys a second for the longest (600s) run, so honest runs fit and the work stays bounded. */
export const MAX_KEYLOG_EVENTS = 5000;
/** Shorter answers can be hit by a lucky or anticipated key, so only these get the per-answer rule. */
export const LONG_ANSWER_DIGITS = 3;
/** Rhythm rule: at least this many correct answers before the solve-time spread is judged. */
export const MIN_ANSWERS_FOR_RHYTHM = 20;
/** Rhythm rule: at least this many gaps between keys inside one answer before their spread is judged. */
export const MIN_KEY_GAPS_FOR_RHYTHM = 40;
/**
 * Rhythm rule: spread (standard deviation / mean) below this is a timer, not a person. Honest solve
 * times swing with the problem (2 + 3 vs 96 / 8) and honest key gaps with the fingers, far above it.
 */
export const MIN_RHYTHM_SPREAD = 0.08;
/** Real user agents fit in this; anything longer is junk we don't want to store. */
export const MAX_USER_AGENT_CHARS = 256;

/** t is milliseconds since the run started; k is one digit "0" to "9", or "Backspace". */
export type SprintKeyEvent = { t: number; k: string };
export type SprintClientMeta = { tabSwitches: number; pasteAttempts: number; userAgent: string };

export type SprintRejectReason =
  | "keylog_too_large"
  | "timestamp_out_of_range"
  | "timestamps_not_monotonic"
  | "paste_attempt"
  | "tab_switches"
  | "superhuman_answer"
  | "superhuman_pace"
  | "robotic_rhythm";

export type SprintVerifyResult =
  | { status: "verified"; score: number }
  | { status: "rejected"; score: number; reason: SprintRejectReason };

/** The keylog or clientMeta is malformed: a bad request, not a rejected run. */
export class SprintShapeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SprintShapeError";
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isInteger = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);

const rejected = (reason: SprintRejectReason, score: number): SprintVerifyResult => ({
  status: "rejected",
  score,
  reason,
});

function validateClientMeta(raw: unknown): SprintClientMeta {
  if (!isRecord(raw)) throw new SprintShapeError("Sprint clientMeta must be an object");
  const { tabSwitches, pasteAttempts, userAgent } = raw;
  if (!isInteger(tabSwitches) || tabSwitches < 0) {
    throw new SprintShapeError("Sprint clientMeta: tabSwitches must be a whole number, 0 or more");
  }
  if (!isInteger(pasteAttempts) || pasteAttempts < 0) {
    throw new SprintShapeError("Sprint clientMeta: pasteAttempts must be a whole number, 0 or more");
  }
  if (typeof userAgent !== "string" || userAgent.length > MAX_USER_AGENT_CHARS) {
    throw new SprintShapeError(`Sprint clientMeta: userAgent must be text up to ${MAX_USER_AGENT_CHARS} characters`);
  }
  return { tabSwitches, pasteAttempts, userAgent };
}

/** An index loop, because array methods skip the holes in a sparse array. */
function validateEvents(raw: readonly unknown[]): SprintKeyEvent[] {
  const out: SprintKeyEvent[] = [];
  for (let i = 0; i < raw.length; i++) {
    const event = raw[i];
    if (!isRecord(event)) throw new SprintShapeError(`Sprint keylog: event ${i} must be an object`);
    const { t, k } = event;
    if (!isInteger(t)) throw new SprintShapeError(`Sprint keylog: event ${i} t must be a whole number`);
    if (typeof k !== "string" || !(k === "Backspace" || /^[0-9]$/.test(k))) {
      throw new SprintShapeError(`Sprint keylog: event ${i} k must be one digit or "Backspace"`);
    }
    out.push({ t, k });
  }
  return out;
}

/** The first offending event wins; range is checked before order. */
function checkTimestamps(events: readonly SprintKeyEvent[], durationMs: number): SprintRejectReason | null {
  let previous = 0;
  for (const { t } of events) {
    if (t < 0 || t > durationMs + SUBMIT_GRACE_MS) return "timestamp_out_of_range";
    if (t < previous) return "timestamps_not_monotonic";
    previous = t;
  }
  return null;
}

/** problem and tMs (since the run started) are the answer itself; digits and ms (the solve gap) are for the rules. */
type Solve = { problem: SprintProblem; tMs: number; digits: number; ms: number };

/** keyGaps: ms between two keys of the same answer (the gap to an answer's first key is its think time). */
type Replay = { solves: Solve[]; keyGaps: number[] };

/** One solve per correct answer. Keys at or after the end of the run are ignored. */
function replay(seed: string, settings: SprintSettings, events: readonly SprintKeyEvent[]): Replay {
  const durationMs = settings.durationSec * 1000;
  // Each answer needs at least one key, so there can't be more answers than events.
  const problems = generateSprintProblems(seed, events.length, settings);
  const solves: Solve[] = [];
  const keyGaps: number[] = [];
  let buffer = "";
  let solvedAt = 0;
  let lastKeyAt: number | null = null; // null at the start of each answer
  for (const { t, k } of events) {
    if (t >= durationMs) break; // timestamps are already known to be in order
    if (lastKeyAt !== null) keyGaps.push(t - lastKeyAt);
    lastKeyAt = t;
    buffer = k === "Backspace" ? buffer.slice(0, -1) : buffer + k;
    const problem = problems[solves.length];
    const answer = String(problem.answer);
    if (buffer !== answer) continue;
    solves.push({ problem, tMs: t, digits: answer.length, ms: t - solvedAt });
    solvedAt = t;
    lastKeyAt = null;
    buffer = "";
  }
  return { solves, keyGaps };
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Standard deviation over mean. All-zero values have no spread at all. */
export function spread(values: readonly number[]): number {
  const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
  if (mean === 0) return 0;
  const variance = values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance) / mean;
}

/**
 * A fixed timer per answer or per key. Runs under MIN_ANSWERS_FOR_PACE correct answers are never
 * judged (nothing to gain), and each signal needs its own minimum sample.
 */
function isRobotic(solves: readonly Solve[], keyGaps: readonly number[]): boolean {
  if (solves.length < MIN_ANSWERS_FOR_PACE) return false;
  if (solves.length >= MIN_ANSWERS_FOR_RHYTHM && spread(solves.map((s) => s.ms)) < MIN_RHYTHM_SPREAD) return true;
  return keyGaps.length >= MIN_KEY_GAPS_FOR_RHYTHM && spread(keyGaps) < MIN_RHYTHM_SPREAD;
}

type VerifyInput = { seed: string; settings: SprintSettings; keylog: unknown; clientMeta: unknown };

/** The rules that need a replayed run. They keep its score. */
function judge({ solves, keyGaps }: Replay, meta: SprintClientMeta): SprintVerifyResult {
  const score = solves.length;
  if (meta.pasteAttempts > 0) return rejected("paste_attempt", score);
  if (meta.tabSwitches >= TAB_SWITCH_LIMIT) return rejected("tab_switches", score);
  if (solves.some((s) => s.digits >= LONG_ANSWER_DIGITS && s.ms < MIN_LONG_ANSWER_MS)) {
    return rejected("superhuman_answer", score);
  }
  if (score >= MIN_ANSWERS_FOR_PACE && median(solves.map((s) => s.ms)) < MIN_MEDIAN_SOLVE_MS) {
    return rejected("superhuman_pace", score);
  }
  if (isRobotic(solves, keyGaps)) return rejected("robotic_rhythm", score);
  return { status: "verified", score };
}

/**
 * The result plus the correct answers behind it: always exactly `result.score` of them. tMs is
 * milliseconds since the run started.
 *
 * Throws SprintShapeError for a malformed keylog or clientMeta, and a plain Error for bad settings (a
 * server bug). Rejections are returned, never thrown.
 */
export function verifySprintRunWithAnswers(input: VerifyInput): {
  result: SprintVerifyResult;
  answers: { problem: SprintProblem; tMs: number }[];
} {
  const settings = validateSprintSettings(input.settings);
  const meta = validateClientMeta(input.clientMeta);
  if (!Array.isArray(input.keylog)) throw new SprintShapeError("Sprint keylog must be an array");
  if (input.keylog.length > MAX_KEYLOG_EVENTS) return { result: rejected("keylog_too_large", 0), answers: [] };
  const events = validateEvents(input.keylog);

  const badTimestamp = checkTimestamps(events, settings.durationSec * 1000);
  if (badTimestamp) return { result: rejected(badTimestamp, 0), answers: [] };

  const replayed = replay(input.seed, settings, events);
  return { result: judge(replayed, meta), answers: replayed.solves.map(({ problem, tMs }) => ({ problem, tMs })) };
}

/** Just the result of verifySprintRunWithAnswers; throws the same errors. */
export function verifySprintRun(input: VerifyInput): SprintVerifyResult {
  return verifySprintRunWithAnswers(input).result;
}
