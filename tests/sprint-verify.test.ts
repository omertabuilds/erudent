import { describe, expect, test } from "vitest";
import { DEFAULT_SPRINT_SETTINGS, generateSprintProblems, type SprintSettings } from "@/lib/sprint";
import {
  LONG_ANSWER_DIGITS,
  MAX_KEYLOG_EVENTS,
  MAX_USER_AGENT_CHARS,
  MIN_ANSWERS_FOR_RHYTHM,
  MIN_KEY_GAPS_FOR_RHYTHM,
  MIN_RHYTHM_SPREAD,
  SprintShapeError,
  spread,
  verifySprintRun,
  type SprintKeyEvent,
} from "@/lib/sprint-verify";

// The Sprint keylog verifier. Pure functions, no database.

/** Fixed ranges, so every problem has the same answer. */
const fixed = (op: "add" | "mul", a: number, b: number): SprintSettings => ({
  durationSec: 30,
  ops: { [op]: { aMin: a, aMax: a, bMin: b, bMax: b } },
});
const ONE = fixed("add", 5, 3); // 8
const TWO = fixed("add", 5, 7); // 12
const THREE = fixed("mul", 10, 12); // 120
const FOUR = fixed("mul", 100, 12); // 1200
const SAME = fixed("add", 5, 6); // 11

const META = { tabSwitches: 0, pasteAttempts: 0, userAgent: "test-agent" };
const verify = (settings: SprintSettings, keylog: unknown, clientMeta: unknown = META) =>
  verifySprintRun({ seed: "unit", settings, keylog, clientMeta });

const ok = (score: number) => ({ status: "verified", score });
const no = (reason: string, score: number) => ({ status: "rejected", score, reason });

/** Keys one second apart. */
const keys = (...ks: string[]): SprintKeyEvent[] => ks.map((k, i) => ({ t: (i + 1) * 1000, k }));
/** Whole answers, each typed within one ms, with the given solve times. */
const solves = (answer: string, gaps: number[]): SprintKeyEvent[] => {
  let t = 0;
  return gaps.flatMap((gap) => {
    t += gap;
    return [...answer].map((k) => ({ t, k }));
  });
};
const fill = (n: number, gap: number) => Array<number>(n).fill(gap);

describe("replay", () => {
  test("honest run with default settings, extra fields can't change the score", () => {
    const keylog: SprintKeyEvent[] = [];
    let t = 0;
    for (const p of generateSprintProblems("unit", 25)) {
      for (const k of String(p.answer)) keylog.push({ t: (t += 300), k });
    }
    const honest = { seed: "unit", settings: DEFAULT_SPRINT_SETTINGS, keylog, clientMeta: META };
    expect(verifySprintRun(honest)).toEqual(ok(25));
    const tampered = { ...honest, score: 9999, clientMeta: { ...META, score: 9999 } };
    expect(verifySprintRun(tampered)).toEqual(ok(25));
  });

  test("a wrong seed doesn't score the same keylog", () => {
    const answers = generateSprintProblems("unit", 10).map((p) => String(p.answer));
    const keylog = keys(...answers.join(""));
    expect(verify(DEFAULT_SPRINT_SETTINGS, keylog)).toEqual(ok(10));
    const other = verifySprintRun({ seed: "other", settings: DEFAULT_SPRINT_SETTINGS, keylog, clientMeta: META });
    expect(other.score).toBeLessThan(10);
  });

  test("Backspace: empty buffer, corrections, and never undoing a counted answer", () => {
    expect(verify(TWO, keys("Backspace", "Backspace", "1", "2"))).toEqual(ok(1));
    expect(verify(TWO, keys("1", "3", "Backspace", "2"))).toEqual(ok(1));
    expect(verify(TWO, keys("1", "Backspace", "Backspace", "1", "2"))).toEqual(ok(1));
    expect(verify(ONE, keys("8", "Backspace", "8"))).toEqual(ok(2));
    expect(verify(ONE, keys("8", "Backspace"))).toEqual(ok(1));
    expect(verify(ONE, keys("Backspace"))).toEqual(ok(0));
  });

  test("Backspace can complete an answer", () => {
    const zero: SprintSettings = fixed("add", 0, 0);
    expect(verify(zero, keys("1", "0", "Backspace", "Backspace", "0"))).toEqual(ok(1));
    expect(verify(TWO, keys("1", "1", "2", "Backspace", "Backspace", "2"))).toEqual(ok(1));
  });

  test("only an exact match counts, and the buffer clears after it", () => {
    expect(verify(TWO, keys("9", "1", "2"))).toEqual(ok(0));
    expect(verify(TWO, keys("0", "1", "2"))).toEqual(ok(0));
    expect(verify(SAME, keys("1", "1", "1"))).toEqual(ok(1));
    expect(verify(SAME, keys("1", "1", "1", "1"))).toEqual(ok(2));
  });

  test("same input, same result, frozen input is fine", () => {
    const keylog = Object.freeze(solves("8", [...fill(6, 100), ...fill(5, 400)]).map((e) => Object.freeze(e)));
    const meta = Object.freeze({ ...META });
    const first = verify(ONE, keylog, meta);
    expect(first).toEqual(no("superhuman_pace", 11));
    expect(verify(ONE, keylog, meta)).toEqual(first);
  });
});

describe("timestamps", () => {
  test.each([
    [-1, no("timestamp_out_of_range", 0)],
    [0, ok(1)],
    [29_999, ok(1)],
    [30_000, ok(0)],
    [40_000, ok(0)],
    [40_001, no("timestamp_out_of_range", 0)],
  ])("boundary %i", (t, expected) => {
    expect(verify(ONE, [{ t, k: "8" }])).toEqual(expected);
  });

  test("equal is fine, reordered rejects with score 0, also in the grace window", () => {
    const at = (...ts: number[]) => verify(ONE, ts.map((t) => ({ t, k: "8" })));
    expect(at(500, 500)).toEqual(ok(2));
    expect(at(500, 499)).toEqual(no("timestamps_not_monotonic", 0));
    expect(at(1000, 3000, 2000)).toEqual(no("timestamps_not_monotonic", 0));
    expect(at(31_000, 30_999)).toEqual(no("timestamps_not_monotonic", 0));
    expect(at(31_000, 29_000)).toEqual(no("timestamps_not_monotonic", 0));
  });

  test("first offending event wins, range before order", () => {
    const at = (...ts: number[]) => verify(ONE, ts.map((t) => ({ t, k: "8" })));
    expect(at(500, -1)).toEqual(no("timestamp_out_of_range", 0));
    expect(at(500, 499, 40_001)).toEqual(no("timestamps_not_monotonic", 0));
    expect(at(40_001, 500)).toEqual(no("timestamp_out_of_range", 0));
  });
});

describe("timing rules", () => {
  test("long answers: below, at and above 150ms", () => {
    expect(LONG_ANSWER_DIGITS).toBe(3);
    expect(verify(THREE, solves("120", [149]))).toEqual(no("superhuman_answer", 1));
    expect(verify(THREE, solves("120", [150]))).toEqual(ok(1));
    expect(verify(THREE, solves("120", [151]))).toEqual(ok(1));
    expect(verify(THREE, solves("120", [1000, 149, 1000]))).toEqual(no("superhuman_answer", 3));
    expect(verify(THREE, solves("120", [1000, 150]))).toEqual(ok(2));
    expect(verify(FOUR, solves("1200", [149]))).toEqual(no("superhuman_answer", 1));
    expect(verify(TWO, solves("12", [1, 1]))).toEqual(ok(2));
  });

  test("median: below, at and above 250ms, 9 vs 10 answers", () => {
    expect(verify(ONE, solves("8", fill(9, 1)))).toEqual(ok(9));
    expect(verify(ONE, solves("8", fill(10, 249)))).toEqual(no("superhuman_pace", 10));
    expect(verify(ONE, solves("8", fill(10, 250)))).toEqual(ok(10));
    expect(verify(ONE, solves("8", fill(10, 251)))).toEqual(ok(10));
  });

  test("odd and even medians, sorted numerically and not rounded", () => {
    const pace = (...gaps: number[]) => verify(ONE, solves("8", gaps));
    expect(pace(...fill(5, 1000), ...fill(5, 90), 250)).toEqual(ok(11));
    expect(pace(...fill(5, 1000), ...fill(5, 90), 249)).toEqual(no("superhuman_pace", 11));
    expect(pace(...fill(5, 1000), ...fill(5, 90))).toEqual(ok(10));
    expect(pace(...fill(5, 251), ...fill(5, 249))).toEqual(ok(10));
    expect(pace(...fill(5, 250), ...fill(5, 249))).toEqual(no("superhuman_pace", 10)); // 249.5
  });
});

/** Each answer's first key `think` ms after the last answer, then one key every `keyGap` ms. */
const typedAt = (answer: string, thinks: number[], keyGap: number | ((i: number) => number)): SprintKeyEvent[] => {
  let t = 0;
  let n = 0;
  return thinks.flatMap((think) =>
    [...answer].map((k, i) => ({ t: (t += i === 0 ? think : typeof keyGap === "number" ? keyGap : keyGap(n++)), k })),
  );
};
/** Deterministic, uneven numbers in [lo, hi): a stand-in for human timing. */
const uneven = (n: number, lo: number, hi: number) => {
  let x = 12345;
  return Array.from({ length: n }, () => lo + ((x = (x * 1103515245 + 12345) % 2 ** 31) % (hi - lo)));
};
/** The same ranges over the longest (600s) run, so slow fixtures fit. */
const minutes = (settings: SprintSettings): SprintSettings => ({ ...settings, durationSec: 600 });
/** Alternates mean - d and mean + d: spread is exactly d / mean. */
const alternating = (n: number, mean: number, d: number) => Array.from({ length: n }, (_, i) => mean + (i % 2 ? d : -d));

describe("rhythm rule", () => {
  test("constants and spread", () => {
    expect([MIN_ANSWERS_FOR_RHYTHM, MIN_KEY_GAPS_FOR_RHYTHM, MIN_RHYTHM_SPREAD]).toEqual([20, 40, 0.08]);
    expect(spread([5, 5, 5])).toBe(0);
    expect(spread([0, 0])).toBe(0);
    expect(spread(alternating(10, 1000, 80))).toBeCloseTo(0.08, 12);
  });

  test("same time per answer: 19 vs 20 answers", () => {
    expect(verify(ONE, solves("8", fill(19, 1000)))).toEqual(ok(19));
    expect(verify(ONE, solves("8", fill(20, 1000)))).toEqual(no("robotic_rhythm", 20));
    expect(verify(minutes(ONE), solves("8", fill(40, 1700)))).toEqual(no("robotic_rhythm", 40));
  });

  test("solve-time spread at the line: 0.08 passes, just under is rejected", () => {
    expect(verify(ONE, solves("8", alternating(20, 1000, 80)))).toEqual(ok(20));
    expect(verify(ONE, solves("8", alternating(20, 1000, 79)))).toEqual(no("robotic_rhythm", 20));
  });

  test("same gap between keys: 39 vs 40 gaps, with uneven think times", () => {
    // 3-digit answers give 2 key gaps each; uneven think times keep the solve-time rule out of it.
    expect(verify(minutes(THREE), typedAt("120", uneven(19, 400, 3000), 150))).toEqual(ok(19));
    expect(verify(minutes(THREE), typedAt("120", uneven(20, 400, 3000), 150))).toEqual(no("robotic_rhythm", 20));
    expect(verify(minutes(THREE), typedAt("120", uneven(20, 400, 3000), (i) => 150 + (i % 2 ? 12 : -12)))).toEqual(ok(20));
    expect(verify(minutes(THREE), typedAt("120", uneven(20, 400, 3000), (i) => 150 + (i % 2 ? 11 : -11)))).toEqual(
      no("robotic_rhythm", 20),
    );
  });

  test("short runs are never judged, even on a perfect timer", () => {
    expect(verify(FOUR, typedAt("1200", fill(9, 800), 100))).toEqual(ok(9)); // 27 gaps, 9 answers
  });

  test("an honest-looking default run with uneven timing passes", () => {
    const problems = generateSprintProblems("unit", 60);
    const thinks = uneven(problems.length, 500, 2500);
    const gaps = uneven(400, 70, 260);
    const keylog: SprintKeyEvent[] = [];
    let t = 0;
    let g = 0;
    problems.forEach((p, i) => {
      [...String(p.answer)].forEach((k, j) => keylog.push({ t: (t += j === 0 ? thinks[i] : gaps[g++]), k }));
    });
    expect(verify(minutes(DEFAULT_SPRINT_SETTINGS), keylog)).toEqual(ok(60));
  });

  test("earlier rules win over the rhythm rule", () => {
    expect(verify(ONE, solves("8", fill(20, 200)))).toEqual(no("superhuman_pace", 20));
    expect(verify(ONE, solves("8", fill(20, 1000)), { ...META, pasteAttempts: 1 })).toEqual(no("paste_attempt", 20));
  });
});

describe("other rejections", () => {
  test("paste, and tab switches 2 vs 3, keep the replayed score", () => {
    const meta = (patch: object) => verify(ONE, keys("8", "8"), { ...META, ...patch });
    expect(meta({ pasteAttempts: 1 })).toEqual(no("paste_attempt", 2));
    expect(meta({ tabSwitches: 2 })).toEqual(ok(2));
    expect(meta({ tabSwitches: 3 })).toEqual(no("tab_switches", 2));
    expect(meta({ tabSwitches: 4 })).toEqual(no("tab_switches", 2));
  });

  test("precedence", () => {
    const fast = solves("120", fill(10, 1));
    const bad = { ...META, pasteAttempts: 1, tabSwitches: 3 };
    expect(verify(THREE, [{ t: -1, k: "1" }], bad)).toEqual(no("timestamp_out_of_range", 0));
    expect(verify(THREE, fast, bad)).toEqual(no("paste_attempt", 10));
    expect(verify(THREE, fast, { ...META, tabSwitches: 3 })).toEqual(no("tab_switches", 10));
    expect(verify(THREE, fast)).toEqual(no("superhuman_answer", 10));
  });

  test("5000 vs 5001 events, without reading the events when too large", () => {
    const log = (n: number) => Array.from({ length: n }, (_, t) => ({ t, k: "1" }));
    expect(verify(ONE, log(MAX_KEYLOG_EVENTS))).toEqual(ok(0));
    expect(verify(ONE, log(MAX_KEYLOG_EVENTS + 1))).toEqual(no("keylog_too_large", 0));
    expect(verify(ONE, new Array(MAX_KEYLOG_EVENTS + 1))).toEqual(no("keylog_too_large", 0));
    expect(() => verify(ONE, new Array(MAX_KEYLOG_EVENTS))).toThrow(SprintShapeError);
  });
});

describe("bad shapes", () => {
  test.each<[string, unknown]>([
    ["missing", undefined],
    ["null", null],
    ["text", "888"],
    ["array-like", { length: 0 }],
    ["null event", [null]],
    ["array event", [[]]],
    ["hole", [{ t: 1, k: "8" }, , { t: 2, k: "8" }]],    ["missing t", [{ k: "8" }]],
    ["text t", [{ t: "1", k: "8" }]],
    ["fractional t", [{ t: 0.5, k: "8" }]],
    ["NaN t", [{ t: NaN, k: "8" }]],
    ["infinite t", [{ t: Infinity, k: "8" }]],
    ["missing k", [{ t: 1 }]],
    ["number k", [{ t: 1, k: 8 }]],
    ["empty k", [{ t: 1, k: "" }]],
    ["two digit k", [{ t: 1, k: "12" }]],
    ["newline k", [{ t: 1, k: "8\n" }]],
    ["minus k", [{ t: 1, k: "-" }]],
    ["non-ASCII digit k", [{ t: 1, k: "٣" }]],
    ["lowercase backspace", [{ t: 1, k: "backspace" }]],
    ["array k", [{ t: 1, k: ["8"] }]],
    ["after a bad timestamp", [{ t: -1, k: "8" }, { t: 1, k: "x" }]],
  ])("keylog: %s", (_name, keylog) => {
    expect(() => verify(ONE, keylog)).toThrow(SprintShapeError);
  });

  test.each<[string, unknown]>([
    ["text", "meta"],
    ["null", null],
    ["array", []],
    ["missing tabSwitches", { pasteAttempts: 0, userAgent: "" }],
    ["negative tabSwitches", { ...META, tabSwitches: -1 }],
    ["NaN tabSwitches", { ...META, tabSwitches: NaN }],
    ["text pasteAttempts", { ...META, pasteAttempts: "0" }],
    ["negative pasteAttempts", { ...META, pasteAttempts: -1 }],
    ["fractional pasteAttempts", { ...META, pasteAttempts: 0.5 }],
    ["missing userAgent", { tabSwitches: 0, pasteAttempts: 0 }],
    ["long userAgent", { ...META, userAgent: "x".repeat(MAX_USER_AGENT_CHARS + 1) }],
  ])("clientMeta: %s", (_name, meta) => {
    expect(() => verify(ONE, [], meta)).toThrow(SprintShapeError);
  });

  test("userAgent can be empty or at the limit", () => {
    expect(verify(ONE, [], { ...META, userAgent: "" })).toEqual(ok(0));
    expect(verify(ONE, [], { ...META, userAgent: "x".repeat(MAX_USER_AGENT_CHARS) })).toEqual(ok(0));
  });

  test("a bad shape beats other rejections, and bad clientMeta beats a large keylog", () => {
    expect(() => verify(ONE, [{ t: 1, k: "x" }], { ...META, pasteAttempts: 1 })).toThrow(SprintShapeError);
    expect(() => verify(ONE, new Array(MAX_KEYLOG_EVENTS + 1), null)).toThrow(SprintShapeError);
  });

  test("bad settings throw a plain Error, before anything else is checked", () => {
    let error: unknown;
    try {
      verify({ durationSec: 30, ops: {} }, null, null);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(SprintShapeError);
  });
});
