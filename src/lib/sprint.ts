/**
 * Sprint: a seeded, deterministic arithmetic problem generator. Pure: no Math.random, Date, DOM or
 * Node-only APIs, so client and server produce the exact same list for the same seed.
 *
 *   add  x + y
 *   sub  (x + y) − x = y
 *   mul  x × y
 *   div  (x × y) ÷ x = y
 *
 * Every problem uses exactly three PRNG draws (op, x, y), so a shorter list is always a prefix of a
 * longer one.
 */

export const SPRINT_LABEL = "Sprint";

export type SprintOp = "add" | "sub" | "mul" | "div";
export type SprintRange = { aMin: number; aMax: number; bMin: number; bMax: number };
/** An op that is absent (or undefined) is disabled. */
export type SprintSettings = { durationSec: number; ops: Partial<Record<SprintOp, SprintRange>> };
export type SprintProblem = {
  index: number;
  op: SprintOp;
  a: number;
  b: number;
  answer: number;
  display: string;
};

export const DEFAULT_SPRINT_SETTINGS: SprintSettings = {
  durationSec: 120,
  ops: {
    add: { aMin: 2, aMax: 100, bMin: 2, bMax: 100 },
    sub: { aMin: 2, aMax: 100, bMin: 2, bMax: 100 },
    mul: { aMin: 2, aMax: 12, bMin: 2, bMax: 100 },
    div: { aMin: 2, aMax: 12, bMin: 2, bMax: 100 },
  },
};

/** Fixed order: never object key order (Postgres jsonb reorders keys). */
const OP_ORDER: readonly SprintOp[] = ["add", "sub", "mul", "div"];
const GLYPH: Record<SprintOp, string> = { add: "+", sub: "−", mul: "×", div: "÷" };

const MIN_DURATION = 30;
const MAX_DURATION = 600;
const MAX_BOUND = 1_000_000;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function validateRange(op: SprintOp, raw: unknown): SprintRange {
  if (!isRecord(raw)) throw new Error(`Sprint settings: ${op} needs a range object`);
  const out: Record<string, number> = {};
  for (const key of ["aMin", "aMax", "bMin", "bMax"] as const) {
    const v = raw[key];
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > MAX_BOUND) {
      throw new Error(`Sprint settings: ${op}.${key} must be a whole number from 0 to ${MAX_BOUND}`);
    }
    out[key] = v;
  }
  const r = out as SprintRange;
  if (r.aMin > r.aMax) throw new Error(`Sprint settings: ${op} aMin can't be above aMax`);
  if (r.bMin > r.bMax) throw new Error(`Sprint settings: ${op} bMin can't be above bMax`);
  if (op === "div" && r.aMin < 1) throw new Error("Sprint settings: div aMin must be at least 1");
  if (op === "sub" && r.bMin < 1) throw new Error("Sprint settings: sub bMin must be at least 1");
  return r;
}

/** Returns clean settings (known fields only) or throws an Error saying what's wrong. */
export function validateSprintSettings(input: unknown): SprintSettings {
  if (!isRecord(input)) throw new Error("Sprint settings must be an object");
  const { durationSec, ops } = input;
  if (
    typeof durationSec !== "number" ||
    !Number.isInteger(durationSec) ||
    durationSec < MIN_DURATION ||
    durationSec > MAX_DURATION
  ) {
    throw new Error(`Sprint settings: durationSec must be a whole number from ${MIN_DURATION} to ${MAX_DURATION}`);
  }
  if (!isRecord(ops)) throw new Error("Sprint settings: ops must be an object");
  for (const key of Object.keys(ops)) {
    if (!(OP_ORDER as readonly string[]).includes(key)) throw new Error(`Sprint settings: unknown op "${key}"`);
  }
  const clean: Partial<Record<SprintOp, SprintRange>> = {};
  for (const op of OP_ORDER) {
    if (ops[op] === undefined) continue;
    clean[op] = validateRange(op, ops[op]);
  }
  if (Object.keys(clean).length === 0) throw new Error("Sprint settings: enable at least one operation");
  return { durationSec, ops: clean };
}

/** FNV-1a over UTF-16 code units, 32-bit. */
function hashSeed(seed: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32: a number from 0 (inclusive) to 1 (exclusive). */
function makeRng(seed: string): () => number {
  let s = hashSeed(seed);
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const int = (lo: number, hi: number, rand: () => number) => lo + Math.floor(rand() * (hi - lo + 1));

export function generateSprintProblems(
  seed: string,
  count: number,
  settings: SprintSettings = DEFAULT_SPRINT_SETTINGS,
): SprintProblem[] {
  const valid = validateSprintSettings(settings);
  const enabled = OP_ORDER.filter((op) => valid.ops[op] !== undefined);
  const rand = makeRng(seed);
  const out: SprintProblem[] = [];
  for (let index = 0; index < count; index++) {
    const op = enabled[Math.min(enabled.length - 1, Math.floor(rand() * enabled.length))];
    const r = valid.ops[op] as SprintRange;
    const x = int(r.aMin, r.aMax, rand);
    const y = int(r.bMin, r.bMax, rand);
    let a: number;
    let b: number;
    let answer: number;
    if (op === "add") [a, b, answer] = [x, y, x + y];
    else if (op === "sub") [a, b, answer] = [x + y, x, y];
    else if (op === "mul") [a, b, answer] = [x, y, x * y];
    else [a, b, answer] = [x * y, x, y];
    out.push({ index, op, a, b, answer, display: `${a} ${GLYPH[op]} ${b}` });
  }
  return out;
}
