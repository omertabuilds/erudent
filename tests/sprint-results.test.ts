import { describe, expect, test } from "vitest";
import { generateSprintProblems, type SprintProblem, type SprintSettings } from "@/lib/sprint";
import { sprintStats } from "@/lib/sprint-client";
import {
  RUN_AGAIN_DELAY_MS,
  acceptsRunAgain,
  formatSeconds,
  opSpeeds,
  rejectReason,
  scoreDeltas,
  slowestSolves,
  solveTimes,
  type Solve,
} from "@/lib/sprint-results";
import type { KeyPress } from "@/lib/sprint-run";
import { verifySprintRun } from "@/lib/sprint-verify";

const settings: SprintSettings = {
  durationSec: 30,
  ops: { add: { aMin: 2, aMax: 100, bMin: 2, bMax: 100 }, mul: { aMin: 2, aMax: 12, bMin: 2, bMax: 100 } },
};
const MS = 30_000;

/**
 * Types every answer, one key about each `step` ms, starting each with a digit that is taken back.
 * `jitter` ms of uneven timing (repeating 0, 1, 2 × jitter) keeps it from reading as a fixed timer.
 */
function typed(problems: SprintProblem[], step: number, jitter = 0): KeyPress[] {
  const keys = problems.flatMap((p) => ["0", "Backspace", ...String(p.answer)]);
  return keys.map((k, i) => ({ t: (i + 1) * step + (i % 3) * jitter, k }));
}

describe("solveTimes", () => {
  const problems = generateSprintProblems("seed", 200, settings);

  test("agrees with the server's replay, backspaces and late keys included", () => {
    const keylog = typed(problems, 200, 40);
    expect(keylog[keylog.length - 1].t).toBeGreaterThan(MS);
    const inGrace = keylog.filter((e) => e.t <= MS + 5000);
    const verified = verifySprintRun({
      seed: "seed",
      settings,
      keylog: inGrace,
      clientMeta: { tabSwitches: 0, pasteAttempts: 0, userAgent: "test" },
    });
    const solves = solveTimes(problems, inGrace, MS);
    expect(verified.status).toBe("verified");
    expect(solves.length).toBeGreaterThan(10);
    expect(solves).toHaveLength(verified.score);
    expect(solves.map((s) => s.problem.index)).toEqual(solves.map((_, i) => i));
    // Every key counts towards the problem it was typed on.
    const end0 = 2 + String(problems[0].answer).length - 1;
    const end1 = end0 + 2 + String(problems[1].answer).length;
    expect(solves[0].ms).toBe(keylog[end0].t);
    expect(solves[1].ms).toBe(keylog[end1].t - keylog[end0].t);
  });

  test("an answer finished at the deadline doesn't count", () => {
    const [p] = problems;
    const keys = [...String(p.answer)];
    const at = (end: number) => keys.map((k, i) => ({ t: i === keys.length - 1 ? end : 1, k }));
    expect(solveTimes(problems, at(MS), MS)).toEqual([]);
    expect(solveTimes(problems, at(MS - 1), MS)).toEqual([{ problem: p, ms: MS - 1 }]);
  });

  test("Backspace on an empty field does nothing, and problems can run out", () => {
    const one = problems.slice(0, 1);
    const keylog = [{ t: 1, k: "Backspace" }, ...typed(problems.slice(0, 2), 10)];
    expect(solveTimes(one, keylog, MS)).toHaveLength(1);
    expect(solveTimes([], keylog, MS)).toEqual([]);
    expect(solveTimes(problems, [], MS)).toEqual([]);
  });
});

describe("speeds", () => {
  const solve = (index: number, op: SprintProblem["op"], ms: number): Solve => ({
    problem: { index, op, a: 1, b: 1, answer: 1, display: "" },
    ms,
  });

  test("ops come in a fixed order, only those solved", () => {
    expect(opSpeeds([solve(0, "div", 900), solve(1, "sub", 100), solve(2, "sub", 200)])).toEqual([
      { op: "sub", count: 2, avgMs: 150 },
      { op: "div", count: 1, avgMs: 900 },
    ]);
  });

  test("slowest: ties in run order, the input untouched, n respected", () => {
    const solves = [solve(0, "add", 5), solve(1, "add", 9), solve(2, "add", 5), solve(3, "add", 9)];
    const before = [...solves];
    expect(slowestSolves(solves).map((s) => s.problem.index)).toEqual([1, 3, 0, 2]);
    expect(slowestSolves(solves, 1).map((s) => s.problem.index)).toEqual([1]);
    expect(solves).toEqual(before);
    expect(slowestSolves([])).toEqual([]);
  });

  test("formatSeconds", () => {
    expect([0, 1000, 1150, 4200, 119_960].map(formatSeconds)).toEqual(["0.0s", "1.0s", "1.2s", "4.2s", "120.0s"]);
  });
});

test("deltas round to one decimal and are never -0", () => {
  expect(scoreDeltas(10, { pb: 0, last10Avg: 9.96 })).toEqual({ pb: 10, last10Avg: 0 });
  expect(scoreDeltas(42, { pb: 45, last10Avg: 41.66 })).toEqual({ pb: -3, last10Avg: 0.3 });
  expect(Object.is(scoreDeltas(10, { pb: 10, last10Avg: 10.04 }).last10Avg, 0)).toBe(true);
});

test("codes that name prototype members get the generic reason", () => {
  const generic = rejectReason();
  for (const code of ["", "constructor", "toString", "__proto__", "hasOwnProperty"]) {
    expect(rejectReason(code)).toBe(generic);
  }
  expect(rejectReason("tab_switches")).not.toBe(generic);
  expect(rejectReason("robotic_rhythm")).not.toBe(generic);
});

test("run again waits, and takes only a fresh Enter", () => {
  expect(acceptsRunAgain({ key: "Enter", repeat: false }, RUN_AGAIN_DELAY_MS)).toBe(true);
  expect(acceptsRunAgain({ key: "Enter", repeat: false }, -Infinity)).toBe(false);
  expect(acceptsRunAgain({ key: "Enter", repeat: true }, RUN_AGAIN_DELAY_MS)).toBe(false);
});

describe("sprintStats", () => {
  type Sb = Parameters<typeof sprintStats>[0];
  const fake = (rpc: (...args: unknown[]) => unknown) => ({ rpc }) as unknown as Sb;

  test("calls sprint_stats with the zetamac preset", async () => {
    const calls: unknown[][] = [];
    const sb = fake(async (...args) => {
      calls.push(args);
      const pb = { score: 0, runId: "r1", date: "2026-11-30T08:00:00+00:00" };
      return { data: { pb, last10Avg: 1.5 }, error: null };
    });
    expect(await sprintStats(sb, "zetamac")).toEqual({ pb: 0, last10Avg: 1.5 });
    expect(calls).toEqual([["sprint_stats", { p_preset: "zetamac" }]]);
  });

  test("pb is the best run's score, or null when there is none or it's bad", async () => {
    const best = { score: 40, runId: "r1", date: "2026-11-30T08:00:00+00:00" };
    const read = (pb: unknown) =>
      sprintStats(
        fake(async () => ({ data: { pb, last10Avg: 3 }, error: null })),
        "zetamac",
      );
    expect(await read(null)).toEqual({ pb: null, last10Avg: 3 });
    expect(await read(best)).toEqual({ pb: 40, last10Avg: 3 });
    for (const score of [-1, NaN, Infinity, "4", null]) {
      expect(await read({ ...best, score })).toEqual({ pb: null, last10Avg: 3 });
    }
    expect(await read({})).toEqual({ pb: null, last10Avg: 3 });
  });

  test("bad fields are null", async () => {
    for (const bad of [-1, NaN, Infinity, "4", null, undefined, {}]) {
      const sb = fake(async () => ({ data: { pb: bad, last10Avg: 3 }, error: null }));
      expect(await sprintStats(sb, "zetamac")).toEqual({ pb: null, last10Avg: 3 });
    }
  });

  test("errors, rejections and data that isn't an object give null", async () => {
    for (const data of [null, undefined, 7, "x", []]) {
      expect(await sprintStats(fake(async () => ({ data, error: null })), "zetamac")).toBeNull();
    }
    expect(await sprintStats(fake(async () => ({ data: { pb: 1 }, error: new Error("x") })), "zetamac")).toBeNull();
    expect(await sprintStats(fake(() => Promise.reject(new Error("offline"))), "zetamac")).toBeNull();
  });
});
