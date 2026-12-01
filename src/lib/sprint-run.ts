/**
 * One Sprint run, as pure state: keys in, score and keylog out. No DOM, clock or randomness in here.
 * The keylog replayed through pressKey always gives back the same run.
 */
import type { SprintOp, SprintProblem } from "@/lib/sprint";
import { clock, spoken, type Op } from "@/lib/warmup";

/** The most keys one run records. */
export const MAX_KEYLOG = 5000;

/** The longest answer custom settings allow is 1,000,000 × 1,000,000: 13 digits. */
const MAX_DIGITS = 13;

/** `t` is whole milliseconds since the first problem; `k` is "0".."9" or "Backspace". */
export type KeyPress = { t: number; k: string };
export type RunState = { index: number; value: string; score: number; keylog: KeyPress[] };

const isKey = (k: unknown): k is string => typeof k === "string" && (k === "Backspace" || /^[0-9]$/.test(k));

export const newRun = (): RunState => ({ index: 0, value: "", score: 0, keylog: [] });

/** One key. Returns the same state, with nothing logged, when the key doesn't count. */
export function pressKey(
  state: RunState,
  k: string,
  t: number,
  problems: SprintProblem[],
  durationMs: number,
): RunState {
  if (!isKey(k) || !Number.isFinite(t) || t < 0 || Math.floor(t) >= durationMs) return state;
  if (state.keylog.length >= MAX_KEYLOG) return state;
  const problem = problems[state.index];
  if (!problem) return state;
  if (k === "Backspace" ? state.value === "" : state.value.length >= MAX_DIGITS) return state;

  const last = state.keylog[state.keylog.length - 1]?.t ?? 0;
  const keylog = [...state.keylog, { t: Math.max(last, Math.floor(t)), k }];
  const value = k === "Backspace" ? state.value.slice(0, -1) : state.value + k;
  if (value === String(problem.answer)) return { index: state.index + 1, value: "", score: state.score + 1, keylog };
  return { ...state, value, keylog };
}

/** The field now reads `raw`: work out the keys that got it there. Anything after a solve is dropped. */
export function applyInput(
  state: RunState,
  raw: string,
  t: number,
  problems: SprintProblem[],
  durationMs: number,
): RunState {
  const want = raw.replace(/\D/g, "");
  const have = state.value;
  let same = 0;
  while (same < have.length && same < want.length && have[same] === want[same]) same++;
  const keys = [...Array<string>(have.length - same).fill("Backspace"), ...want.slice(same)];

  let next = state;
  for (const k of keys) {
    next = pressKey(next, k, t, problems, durationMs);
    if (next.index !== state.index) break;
  }
  return next;
}

/** What is safe to send: valid entries only, in order, at most MAX_KEYLOG. */
export function cleanKeylog(raw: unknown, durationMs: number): KeyPress[] {
  if (!Array.isArray(raw)) return [];
  const out: KeyPress[] = [];
  for (const entry of raw as unknown[]) {
    if (out.length >= MAX_KEYLOG) break;
    if (typeof entry !== "object" || entry === null) continue;
    const { t, k } = entry as { t?: unknown; k?: unknown };
    if (typeof t !== "number" || !Number.isInteger(t) || t < 0 || t >= durationMs || !isKey(k)) continue;
    out.push({ t, k });
  }
  return out;
}

/** The score to match at each second from 0 to the end, or null if the data isn't exactly that. */
export function cleanPace(raw: unknown, durationSec: number): number[] | null {
  if (!Array.isArray(raw) || raw.length !== durationSec + 1) return null;
  const pace: number[] = [];
  // Array.from turns holes into undefined, so a sparse array fails too.
  for (const n of Array.from<unknown>(raw)) {
    if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return null;
    pace.push(n);
  }
  return pace;
}

const elapsed = (ms: number) => (Number.isFinite(ms) && ms > 0 ? ms : 0);

/** How far ahead (+) or behind (−) the pace this score is. Null with no pace. */
export function paceDelta(score: number, pace: number[] | null, elapsedMs: number): number | null {
  if (!pace || pace.length === 0) return null;
  const second = Math.min(pace.length - 1, Math.floor(elapsed(elapsedMs) / 1000));
  return Math.round(score - pace[second]) || 0; // never -0
}

export function formatDelta(delta: number): string {
  if (delta > 0) return `+${delta}`;
  return delta < 0 ? `−${-delta}` : "0";
}

/** Time left, rounded up to the second. */
export function clockLabel(elapsedMs: number, durationMs: number): string {
  return clock(Math.ceil(Math.max(0, durationMs - elapsed(elapsedMs)) / 1000));
}

/** 3, 2, 1, then 0 once it's time to go. */
export function countdownAt(elapsedMs: number): number {
  return Math.max(0, 3 - Math.floor(elapsed(elapsedMs) / 1000));
}

const GLYPH: Record<SprintOp, Op> = { add: "+", sub: "−", mul: "×", div: "÷" };

/** Spoken form for screen readers: "47 plus 38". */
export const spokenProblem = (p: SprintProblem) => spoken({ a: p.a, b: p.b, op: GLYPH[p.op], answer: p.answer });

/** The one line under a finished run's score. */
export function statusLine(status: string, isPB: boolean): string {
  if (status === "rejected") return "This run didn't count.";
  if (status === "expired") return "This run expired.";
  const line = status === "verified" ? "Verified." : status === "pending" ? "Being checked." : "Sent.";
  return isPB ? `${line} Personal best.` : line;
}
