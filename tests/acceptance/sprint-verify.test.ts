import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { DEFAULT_SPRINT_SETTINGS, generateSprintProblems, type SprintSettings } from "@/lib/sprint";

// Definition of done for the pure Sprint replay/verify library.

type Key = { t: number; k: string };
type Result = { status: string; score: number; reason?: string };
type VerifyModule = {
  verifySprintRun: (input: unknown) => Result;
  SprintShapeError: new (...args: never[]) => Error;
} & Record<string, unknown>;

const FILE = fileURLToPath(new URL("../../src/lib/sprint-verify.ts", import.meta.url));

async function load(): Promise<VerifyModule> {
  expect(existsSync(FILE), "src/lib/sprint-verify.ts should exist").toBe(true);
  const mod = (await import(/* @vite-ignore */ FILE)) as VerifyModule;
  expect(typeof mod.verifySprintRun).toBe("function");
  expect(typeof mod.SprintShapeError).toBe("function");
  return mod;
}

/** Fixed ranges, so every problem has the same answer. */
const ONE: SprintSettings = { durationSec: 30, ops: { add: { aMin: 5, aMax: 5, bMin: 3, bMax: 3 } } }; // 8
const TWO: SprintSettings = { durationSec: 30, ops: { add: { aMin: 5, aMax: 5, bMin: 7, bMax: 7 } } }; // 12
const THREE: SprintSettings = { durationSec: 30, ops: { mul: { aMin: 10, aMax: 10, bMin: 12, bMax: 12 } } }; // 120

const META = { tabSwitches: 0, pasteAttempts: 0, userAgent: "test-agent" };
const run = (settings: SprintSettings, keylog: unknown, clientMeta: unknown = META) => ({
  seed: "seed-1",
  settings,
  keylog,
  clientMeta,
});
/** Every digit of the answer arrives at the same ms, so only the solve times matter. */
const answersAt = (answer: string, times: number[]): Key[] => times.flatMap((t) => [...answer].map((k) => ({ t, k })));
const cumulative = (gaps: number[]) => {
  let t = 0;
  return gaps.map((g) => (t += g));
};
const times = (n: number, gap: number) => Array<number>(n).fill(gap);
const keys = (...ks: string[]): Key[] => ks.map((k, i) => ({ t: (i + 1) * 1000, k }));

const verified = (score: number) => ({ status: "verified", score });
const rejected = (reason: string) => ({ status: "rejected", reason });

describe("module", () => {
  test("exports the limits as named constants", async () => {
    expect(await load()).toMatchObject({
      MIN_LONG_ANSWER_MS: 150,
      MIN_MEDIAN_SOLVE_MS: 250,
      MIN_ANSWERS_FOR_PACE: 10,
      SUBMIT_GRACE_MS: 10_000,
      TAB_SWITCH_LIMIT: 3,
      MAX_KEYLOG_EVENTS: 5000,
    });
  });

  test("is portable: relative sprint import, no clock, randomness or Node APIs", async () => {
    await load();
    const code = readFileSync(FILE, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "");
    expect(code).toMatch(/from\s+["']\.\/sprint["']/);
    expect(code).not.toMatch(/from\s+["'](@\/|node:)/);
    expect(code).not.toMatch(/\bDate\b|Math\.random|\bperformance\.|\bprocess\./);
  });
});

describe("replay", () => {
  test("an honest run with corrected mistakes gets its real score", async () => {
    const { verifySprintRun } = await load();
    const keylog: Key[] = [];
    let t = 0;
    // Uneven like a person: a fixed timer between keys is rejected as robotic_rhythm.
    const press = (k: string) => keylog.push({ t: (t += 200 + (keylog.length % 3) * 40), k });
    for (const p of generateSprintProblems("seed-1", 20)) {
      const answer = String(p.answer);
      press(answer[0] === "9" ? "1" : "9");
      press("Backspace");
      for (const k of answer) press(k);
    }
    expect(verifySprintRun(run(DEFAULT_SPRINT_SETTINGS, keylog))).toEqual(verified(20));
  });

  test("an empty keylog scores 0", async () => {
    const { verifySprintRun } = await load();
    expect(verifySprintRun(run(ONE, []))).toEqual(verified(0));
  });

  test("a client score can't affect the result", async () => {
    const { verifySprintRun } = await load();
    const honest = run(ONE, keys("8", "8"));
    expect(verifySprintRun({ ...honest, score: 9999 })).toEqual(verified(2));
  });

  test("Backspace and exact matching", async () => {
    const { verifySprintRun } = await load();
    const score = (s: SprintSettings, ...ks: string[]) => verifySprintRun(run(s, keys(...ks)));
    expect(score(ONE, "Backspace", "Backspace", "8")).toEqual(verified(1));
    expect(score(ONE, "8", "Backspace", "8")).toEqual(verified(2));
    expect(score(TWO, "1", "3", "Backspace", "2")).toEqual(verified(1));
    expect(score(TWO, "9", "1", "2")).toEqual(verified(0));
    expect(score(TWO, "0", "1", "2")).toEqual(verified(0));
  });

  test("long runs never run out of problems", async () => {
    const { verifySprintRun } = await load();
    // 250, 300, 250, 200 ms in turn: median 250, under 600 s in all, and not a fixed timer.
    const keylog = answersAt("8", cumulative(Array.from({ length: 2399 }, (_, i) => [250, 300, 250, 200][i % 4])));
    expect(verifySprintRun(run({ ...ONE, durationSec: 600 }, keylog))).toEqual(verified(2399));
  });

  test("same input, same result, input untouched", async () => {
    const { verifySprintRun } = await load();
    const input = run(THREE, answersAt("120", [1000, 2500, 2600]));
    const before = JSON.stringify(input);
    const first = verifySprintRun(input);
    expect(first).toMatchObject(rejected("superhuman_answer"));
    expect(verifySprintRun(input)).toEqual(first);
    expect(JSON.stringify(input)).toBe(before);
  });
});

describe("timestamps", () => {
  test("range boundaries", async () => {
    const { verifySprintRun } = await load();
    const at = (t: number) => verifySprintRun(run(ONE, [{ t, k: "8" }]));
    expect(at(-1)).toMatchObject(rejected("timestamp_out_of_range"));
    expect(at(0)).toEqual(verified(1));
    expect(at(29_999)).toEqual(verified(1));
    expect(at(30_000)).toEqual(verified(0));
    expect(at(40_000)).toEqual(verified(0));
    expect(at(40_001)).toMatchObject(rejected("timestamp_out_of_range"));
  });

  test("a grace-window key can't finish an answer", async () => {
    const { verifySprintRun } = await load();
    const keylog = [
      { t: 29_999, k: "1" },
      { t: 30_000, k: "2" },
    ];
    expect(verifySprintRun(run(TWO, keylog))).toEqual(verified(0));
  });

  test("equal is allowed, any decrease rejects", async () => {
    const { verifySprintRun } = await load();
    const pair = (a: number, b: number) =>
      verifySprintRun(
        run(ONE, [
          { t: a, k: "8" },
          { t: b, k: "8" },
        ]),
      );
    expect(pair(1000, 1000)).toEqual(verified(2));
    expect(pair(1000, 999)).toMatchObject(rejected("timestamps_not_monotonic"));
    expect(pair(30_005, 30_004)).toMatchObject(rejected("timestamps_not_monotonic"));
  });
});

describe("timing rules", () => {
  test("3+ digit answers need 150ms", async () => {
    const { verifySprintRun } = await load();
    const three = (...at: number[]) => verifySprintRun(run(THREE, answersAt("120", at)));
    expect(three(149)).toMatchObject(rejected("superhuman_answer"));
    expect(three(150)).toEqual(verified(1));
    expect(three(1000, 1149)).toMatchObject(rejected("superhuman_answer"));
    expect(three(1000, 1150)).toEqual(verified(2));
    expect(verifySprintRun(run(TWO, answersAt("12", [1, 2])))).toEqual(verified(2));
  });

  test("median pace needs 250ms, from 10 answers on", async () => {
    const { verifySprintRun } = await load();
    const pace = (gaps: number[]) => verifySprintRun(run(ONE, answersAt("8", cumulative(gaps))));
    expect(pace(times(9, 249))).toEqual(verified(9));
    expect(pace(times(10, 249))).toMatchObject(rejected("superhuman_pace"));
    expect(pace(times(10, 250))).toEqual(verified(10));
  });

  test("the median is sorted, and averaged for even counts", async () => {
    const { verifySprintRun } = await load();
    const pace = (gaps: number[]) => verifySprintRun(run(ONE, answersAt("8", cumulative(gaps))));
    expect(pace([...times(5, 300), ...times(5, 200)])).toEqual(verified(10));
    expect(pace([...times(5, 300), ...times(5, 199)])).toMatchObject(rejected("superhuman_pace"));
    expect(pace([...times(5, 400), ...times(5, 100), 250])).toEqual(verified(11));
    expect(pace([...times(5, 400), ...times(5, 100), 249])).toMatchObject(rejected("superhuman_pace"));
  });
});

describe("other rejections", () => {
  test("paste and tab switches", async () => {
    const { verifySprintRun } = await load();
    const meta = (patch: object) => verifySprintRun(run(ONE, keys("8"), { ...META, ...patch }));
    expect(meta({ pasteAttempts: 1 })).toMatchObject(rejected("paste_attempt"));
    expect(meta({ tabSwitches: 2 })).toEqual(verified(1));
    expect(meta({ tabSwitches: 3 })).toMatchObject(rejected("tab_switches"));
  });

  test("5000 events are fine, 5001 reject", async () => {
    const { verifySprintRun } = await load();
    const log = (n: number) => Array.from({ length: n }, (_, i) => ({ t: i, k: "1" }));
    expect(verifySprintRun(run(ONE, log(5000)))).toEqual(verified(0));
    expect(verifySprintRun(run(ONE, log(5001)))).toMatchObject(rejected("keylog_too_large"));
  });
});

describe("bad shapes throw SprintShapeError instead of rejecting", () => {
  test("keylog", async () => {
    const { verifySprintRun, SprintShapeError } = await load();
    const bad: [string, unknown][] = [
      ["missing", undefined],
      ["null", null],
      ["object", {}],
      ["null event", [null]],
      ["hole", new Array(1)],
      ["text t", [{ t: "1", k: "8" }]],
      ["fractional t", [{ t: 1.5, k: "8" }]],
      ["NaN t", [{ t: NaN, k: "8" }]],
      ["missing k", [{ t: 1 }]],
      ["number k", [{ t: 1, k: 8 }]],
      ["letter k", [{ t: 1, k: "a" }]],
      ["two digit k", [{ t: 1, k: "88" }]],
      ["empty k", [{ t: 1, k: "" }]],
      ["bad shape after a bad timestamp", [{ t: -1, k: "8" }, { t: 1, k: "Enter" }]],
    ];
    for (const [name, keylog] of bad) {
      expect(() => verifySprintRun(run(ONE, keylog)), name).toThrow(SprintShapeError);
    }
  });

  test("clientMeta", async () => {
    const { verifySprintRun, SprintShapeError } = await load();
    const bad: [string, unknown][] = [
      ["null", null],
      ["array", []],
      ["empty", {}],
      ["text tabSwitches", { ...META, tabSwitches: "0" }],
      ["negative tabSwitches", { ...META, tabSwitches: -1 }],
      ["fractional pasteAttempts", { ...META, pasteAttempts: 0.5 }],
      ["negative pasteAttempts", { ...META, pasteAttempts: -1 }],
      ["number userAgent", { ...META, userAgent: 1 }],
      ["long userAgent", { ...META, userAgent: "x".repeat(257) }],
    ];
    for (const [name, meta] of bad) {
      expect(() => verifySprintRun(run(ONE, [], meta)), name).toThrow(SprintShapeError);
    }
    expect(verifySprintRun(run(ONE, [], { ...META, userAgent: "x".repeat(256) }))).toEqual(verified(0));
  });
});
