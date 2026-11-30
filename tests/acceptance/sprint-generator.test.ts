import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test, vi } from "vitest";

// Definition of done for the seeded Sprint problem generator.

type Op = "add" | "sub" | "mul" | "div";
type Range = { aMin: number; aMax: number; bMin: number; bMax: number };
type Settings = { durationSec: number; ops: Partial<Record<Op, Range>> };
type Problem = { index: number; op: Op; a: number; b: number; answer: number; display: string };
type SprintModule = {
  SPRINT_LABEL: string;
  DEFAULT_SPRINT_SETTINGS: Settings;
  validateSprintSettings: (input: unknown) => Settings;
  generateSprintProblems: (seed: string, count: number, settings?: Settings) => Problem[];
};

const FILE = fileURLToPath(new URL("../../src/lib/sprint.ts", import.meta.url));

async function load(): Promise<SprintModule> {
  expect(existsSync(FILE), "src/lib/sprint.ts should exist").toBe(true);
  const mod = (await import(/* @vite-ignore */ FILE)) as SprintModule;
  expect(typeof mod.generateSprintProblems).toBe("function");
  expect(typeof mod.validateSprintSettings).toBe("function");
  return mod;
}

const between = (n: number, lo: number, hi: number) => Number.isInteger(n) && n >= lo && n <= hi;
const GLYPH: Record<Op, string> = { add: "+", sub: "−", mul: "×", div: "÷" };

describe("constants", () => {
  test("label and default settings", async () => {
    const { SPRINT_LABEL, DEFAULT_SPRINT_SETTINGS } = await load();
    expect(SPRINT_LABEL).toBe("Sprint");
    expect(DEFAULT_SPRINT_SETTINGS).toEqual({
      durationSec: 120,
      ops: {
        add: { aMin: 2, aMax: 100, bMin: 2, bMax: 100 },
        sub: { aMin: 2, aMax: 100, bMin: 2, bMax: 100 },
        mul: { aMin: 2, aMax: 12, bMin: 2, bMax: 100 },
        div: { aMin: 2, aMax: 12, bMin: 2, bMax: 100 },
      },
    });
  });
});

describe("determinism", () => {
  test("same seed gives the same 500 problems, without Math.random", async () => {
    const { generateSprintProblems } = await load();
    const random = vi.spyOn(Math, "random");
    try {
      const first = generateSprintProblems("seed-1", 500);
      const second = generateSprintProblems("seed-1", 500);
      expect(first).toHaveLength(500);
      expect(first.map((p) => p.index)).toEqual(Array.from({ length: 500 }, (_, i) => i));
      expect(second).toEqual(first);
      expect(random).not.toHaveBeenCalled();
    } finally {
      random.mockRestore();
    }
  });

  test("different seeds differ", async () => {
    const { generateSprintProblems } = await load();
    expect(generateSprintProblems("seed-1", 500)).not.toEqual(generateSprintProblems("seed-2", 500));
  });

  test("a shorter list is a prefix of a longer one", async () => {
    const { generateSprintProblems } = await load();
    expect(generateSprintProblems("prefix", 20)).toEqual(generateSprintProblems("prefix", 500).slice(0, 20));
  });

  test("the key order of ops doesn't matter", async () => {
    const { generateSprintProblems, DEFAULT_SPRINT_SETTINGS: d } = await load();
    const reordered: Settings = {
      ops: { div: d.ops.div, mul: d.ops.mul, sub: d.ops.sub, add: d.ops.add },
      durationSec: d.durationSec,
    };
    expect(generateSprintProblems("order", 200, reordered)).toEqual(generateSprintProblems("order", 200));
  });
});

describe("problems", () => {
  test("default ranges, correct answers and display", async () => {
    const { generateSprintProblems } = await load();
    const all = generateSprintProblems("ranges", 4000);
    expect(all).toHaveLength(4000);
    for (const p of all) {
      expect(p.display).toBe(`${p.a} ${GLYPH[p.op]} ${p.b}`);
      if (p.op === "add") {
        expect(between(p.a, 2, 100) && between(p.b, 2, 100)).toBe(true);
        expect(p.answer).toBe(p.a + p.b);
      } else if (p.op === "sub") {
        expect(between(p.b, 2, 100) && between(p.answer, 2, 100)).toBe(true);
        expect(p.answer).toBe(p.a - p.b);
      } else if (p.op === "mul") {
        expect(between(p.a, 2, 12) && between(p.b, 2, 100)).toBe(true);
        expect(p.answer).toBe(p.a * p.b);
      } else {
        expect(p.op).toBe("div");
        expect(between(p.b, 2, 12) && between(p.answer, 2, 100)).toBe(true);
        expect(p.answer).toBe(p.a / p.b);
      }
    }
  });

  test("operations come up about equally", async () => {
    const { generateSprintProblems } = await load();
    const all = generateSprintProblems("uniform", 4000);
    for (const op of ["add", "sub", "mul", "div"] as const) {
      const share = all.filter((p) => p.op === op).length / all.length;
      expect(share).toBeGreaterThan(0.2);
      expect(share).toBeLessThan(0.3);
    }
  });

  test("custom ranges and a single enabled op are respected", async () => {
    const { generateSprintProblems } = await load();
    const range: Range = { aMin: 5, aMax: 5, bMin: 3, bMax: 3 };
    const expected: Record<Op, [number, number, number]> = {
      add: [5, 3, 8],
      sub: [8, 5, 3],
      mul: [5, 3, 15],
      div: [15, 5, 3],
    };
    for (const op of ["add", "sub", "mul", "div"] as const) {
      const problems = generateSprintProblems("custom", 10, { durationSec: 60, ops: { [op]: range } });
      expect(problems).toHaveLength(10);
      for (const p of problems) {
        expect(p.op).toBe(op);
        expect([p.a, p.b, p.answer]).toEqual(expected[op]);
      }
    }
  });
});

describe("settings validation", () => {
  const good: Range = { aMin: 2, aMax: 10, bMin: 2, bMax: 10 };
  const withRange = (op: Op, patch: Partial<Range>) => ({ durationSec: 120, ops: { [op]: { ...good, ...patch } } });

  test("accepts good settings", async () => {
    const { validateSprintSettings, DEFAULT_SPRINT_SETTINGS } = await load();
    expect(validateSprintSettings(DEFAULT_SPRINT_SETTINGS)).toEqual(DEFAULT_SPRINT_SETTINGS);
    for (const durationSec of [30, 600]) {
      const s = { durationSec, ops: { add: good } };
      expect(validateSprintSettings(s)).toEqual(s);
    }
    expect(() => validateSprintSettings(withRange("add", { aMin: 7, aMax: 7 }))).not.toThrow();
  });

  test("rejects bad settings", async () => {
    const { validateSprintSettings } = await load();
    const bad: [string, unknown][] = [
      ["null", null],
      ["no ops field", { durationSec: 120 }],
      ["no ops enabled", { durationSec: 120, ops: {} }],
      ["unknown op", { durationSec: 120, ops: { pow: good } }],
      ["duration too short", { durationSec: 29, ops: { add: good } }],
      ["duration too long", { durationSec: 601, ops: { add: good } }],
      ["duration NaN", { durationSec: NaN, ops: { add: good } }],
      ["duration as text", { durationSec: "120", ops: { add: good } }],
      ["a min > max", withRange("add", { aMin: 11 })],
      ["b min > max", withRange("mul", { bMin: 11 })],
      ["fractional bound", withRange("add", { aMin: 2.5 })],
      ["infinite bound", withRange("add", { aMax: Infinity })],
      ["missing range", { durationSec: 120, ops: { add: {} } }],
      ["division by zero", withRange("div", { aMin: 0 })],
      ["subtraction answer not positive", withRange("sub", { bMin: 0 })],
    ];
    for (const [name, input] of bad) {
      expect(() => validateSprintSettings(input), name).toThrow();
    }
  });

  test("the generator refuses bad settings", async () => {
    const { generateSprintProblems } = await load();
    expect(() => generateSprintProblems("x", 5, { durationSec: 120, ops: {} })).toThrow();
    expect(() => generateSprintProblems("x", 5, withRange("add", { aMin: 11 }) as Settings)).toThrow();
  });
});
