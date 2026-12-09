/** What the Sprint results screen shows, worked out from a finished run. Pure: no DOM, clock or React. */
import type { SprintOp, SprintProblem } from "@/lib/sprint";
import type { SprintStats } from "@/lib/sprint-client";
import type { KeyPress } from "@/lib/sprint-run";
import type { SprintRejectReason } from "@/lib/sprint-verify";

export type Solve = { problem: SprintProblem; ms: number };
export type OpSpeed = { op: SprintOp; count: number; avgMs: number };

/** Same rule as replay() in sprint-verify: the first solve counts from 0, later ones from the solve before. */
export function solveTimes(problems: SprintProblem[], keylog: KeyPress[], durationMs: number): Solve[] {
  const solves: Solve[] = [];
  let value = "";
  let solvedAt = 0;
  for (const { t, k } of keylog) {
    if (t >= durationMs) continue;
    const problem = problems[solves.length];
    if (!problem) break;
    value = k === "Backspace" ? value.slice(0, -1) : value + k;
    if (value !== String(problem.answer)) continue;
    solves.push({ problem, ms: t - solvedAt });
    solvedAt = t;
    value = "";
  }
  return solves;
}

const OPS: readonly SprintOp[] = ["add", "sub", "mul", "div"];

export function opSpeeds(solves: Solve[]): OpSpeed[] {
  return OPS.flatMap((op) => {
    const mine = solves.filter((s) => s.problem.op === op);
    if (mine.length === 0) return [];
    return [{ op, count: mine.length, avgMs: mine.reduce((sum, s) => sum + s.ms, 0) / mine.length }];
  });
}

/** Slowest first. Sorting is stable, so ties stay in run order. */
export function slowestSolves(solves: Solve[], n = 5): Solve[] {
  return [...solves].sort((a, b) => b.ms - a.ms).slice(0, n);
}

/** Rounded before toFixed, which would turn 1150 into "1.1". */
export const formatSeconds = (ms: number) => `${(Math.round(ms / 100) / 10).toFixed(1)}s`;

export function scoreDeltas(
  score: number,
  stats: SprintStats | null,
): { pb: number | null; last10Avg: number | null } {
  const delta = (from: number | null | undefined) =>
    from === null || from === undefined ? null : Math.round((score - from) * 10) / 10 || 0; // never -0
  return { pb: delta(stats?.pb), last10Avg: delta(stats?.last10Avg) };
}

const REJECT_REASONS: Record<SprintRejectReason, string> = {
  keylog_too_large: "The run recorded more key presses than the limit.",
  timestamp_out_of_range: "Some key presses were timed outside the run.",
  timestamps_not_monotonic: "Some key presses were recorded out of order.",
  paste_attempt: "A paste or drop into the answer field was recorded.",
  tab_switches: "The tab was hidden three or more times.",
  superhuman_answer: "An answer of three or more digits came in under the minimum time.",
  superhuman_pace: "The median time per answer was under the minimum.",
  robotic_rhythm: "The timing between answers or key presses was too even to be typed by hand.",
};

/** Codes come from the server: anything unknown gets the generic sentence, never the code itself. */
export function rejectReason(code?: string): string {
  return code !== undefined && Object.hasOwn(REJECT_REASONS, code)
    ? REJECT_REASONS[code as SprintRejectReason]
    : "The run couldn't be verified.";
}

/** Long enough that a key meant for the run doesn't start the next one. */
export const RUN_AGAIN_DELAY_MS = 600;

export function acceptsRunAgain(e: { key: string; repeat: boolean }, sinceShownMs: number): boolean {
  return e.key === "Enter" && !e.repeat && sinceShownMs >= RUN_AGAIN_DELAY_MS;
}
