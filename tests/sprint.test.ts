import { describe, expect, test } from "vitest";
import {
  DEFAULT_SPRINT_SETTINGS,
  SPRINT_LABEL,
  generateSprintProblems,
  validateSprintSettings,
  type SprintOp,
} from "@/lib/sprint";

// The Sprint problem generator. Pure functions, no database.

const good = { aMin: 2, aMax: 10, bMin: 2, bMax: 10 };
const only = (op: SprintOp, patch: Record<string, unknown> = {}) => ({
  durationSec: 120,
  ops: { [op]: { ...good, ...patch } },
});

describe("generateSprintProblems", () => {
  test("label", () => {
    expect(SPRINT_LABEL).toBe("Sprint");
  });

  test("same seed gives the same 500 problems, different seeds differ", () => {
    const a = generateSprintProblems("s1", 500);
    expect(a).toHaveLength(500);
    expect(generateSprintProblems("s1", 500)).toEqual(a);
    expect(generateSprintProblems("s2", 500)).not.toEqual(a);
  });

  test("shorter list is a prefix of a longer one", () => {
    expect(generateSprintProblems("p", 10)).toEqual(generateSprintProblems("p", 100).slice(0, 10));
  });

  test("sub is never negative and div is always whole", () => {
    for (const p of generateSprintProblems("math", 4000)) {
      if (p.op === "sub") expect(p.a - p.b).toBeGreaterThan(0);
      if (p.op === "div") {
        expect(p.a % p.b).toBe(0);
        expect(Number.isInteger(p.answer)).toBe(true);
      }
    }
  });

  test("ranges are respected and both ends are reached", () => {
    const ps = generateSprintProblems("range", 3000, { durationSec: 60, ops: { add: good } });
    const as = ps.map((p) => p.a);
    const bs = ps.map((p) => p.b);
    expect(Math.min(...as)).toBe(2);
    expect(Math.max(...as)).toBe(10);
    expect(Math.min(...bs)).toBe(2);
    expect(Math.max(...bs)).toBe(10);
  });

  test("ops are roughly uniform", () => {
    const ps = generateSprintProblems("uniform", 4000);
    for (const op of ["add", "sub", "mul", "div"]) {
      const share = ps.filter((p) => p.op === op).length / ps.length;
      expect(share).toBeGreaterThan(0.2);
      expect(share).toBeLessThan(0.3);
    }
  });

  test("op key order doesn't matter", () => {
    const d = DEFAULT_SPRINT_SETTINGS;
    const flipped = { durationSec: 120, ops: { div: d.ops.div, mul: d.ops.mul, sub: d.ops.sub, add: d.ops.add } };
    expect(generateSprintProblems("k", 100, flipped)).toEqual(generateSprintProblems("k", 100));
  });

  test("pinned snapshot for a fixed seed", () => {
    expect(generateSprintProblems("sprint-pin", 5).map((p) => `${p.display} = ${p.answer}`)).toEqual([
      "8 + 77 = 85",
      "94 − 74 = 20",
      "165 ÷ 11 = 15",
      "68 + 11 = 79",
      "97 − 18 = 79",
    ]);
  });

  test("bad settings throw", () => {
    expect(() => generateSprintProblems("x", 5, { durationSec: 120, ops: {} })).toThrow();
  });
});

describe("validateSprintSettings", () => {
  test("accepts defaults and the duration limits, and drops unknown fields", () => {
    expect(validateSprintSettings(DEFAULT_SPRINT_SETTINGS)).toEqual(DEFAULT_SPRINT_SETTINGS);
    expect(validateSprintSettings({ ...only("add"), durationSec: 30 }).durationSec).toBe(30);
    expect(validateSprintSettings({ ...only("add"), durationSec: 600 }).durationSec).toBe(600);
    expect(validateSprintSettings({ ...only("add"), extra: 1 })).toEqual(only("add"));
    expect(validateSprintSettings({ durationSec: 60, ops: { add: good, mul: undefined } }).ops).toEqual({ add: good });
  });

  test("rejects each kind of bad input", () => {
    const bad: [string, unknown][] = [
      ["null", null],
      ["array", []],
      ["no ops", { durationSec: 120 }],
      ["ops not an object", { durationSec: 120, ops: 5 }],
      ["none enabled", { durationSec: 120, ops: {} }],
      ["only undefined ops", { durationSec: 120, ops: { add: undefined } }],
      ["unknown op", { durationSec: 120, ops: { add: good, pow: good } }],
      ["duration too short", { ...only("add"), durationSec: 29 }],
      ["duration too long", { ...only("add"), durationSec: 601 }],
      ["duration fractional", { ...only("add"), durationSec: 60.5 }],
      ["duration NaN", { ...only("add"), durationSec: NaN }],
      ["duration text", { ...only("add"), durationSec: "120" }],
      ["missing range", { durationSec: 120, ops: { add: {} } }],
      ["range null", { durationSec: 120, ops: { add: null } }],
      ["negative bound", only("add", { aMin: -1 })],
      ["fractional bound", only("add", { aMin: 2.5 })],
      ["infinite bound", only("add", { aMax: Infinity })],
      ["bound too big", only("add", { aMax: 1_000_001 })],
      ["a min > max", only("add", { aMin: 11 })],
      ["b min > max", only("mul", { bMin: 11 })],
      ["div by zero", only("div", { aMin: 0 })],
      ["sub not positive", only("sub", { bMin: 0 })],
    ];
    for (const [name, input] of bad) expect(() => validateSprintSettings(input), name).toThrow(Error);
  });
});
