import { describe, expect, test } from "vitest";
import { DEFAULT_SPRINT_SETTINGS, generateSprintProblems, type SprintSettings } from "@/lib/sprint";
import { verifySprintRun, type SprintKeyEvent } from "@/lib/sprint-verify";
import { rejectReason } from "@/lib/sprint-results";

// Definition of done for the robotic_rhythm rule in the Sprint verifier.

const ONE: SprintSettings = { durationSec: 30, ops: { add: { aMin: 5, aMax: 5, bMin: 3, bMax: 3 } } }; // 8
const THREE: SprintSettings = { durationSec: 30, ops: { mul: { aMin: 10, aMax: 10, bMin: 12, bMax: 12 } } }; // 120
const META = { tabSwitches: 0, pasteAttempts: 0, userAgent: "test-agent" };

const verify = (settings: SprintSettings, keylog: SprintKeyEvent[], clientMeta: object = META) =>
  verifySprintRun({ seed: "rhythm", settings, keylog, clientMeta });
const ok = (score: number) => ({ status: "verified", score });
const no = (reason: string, score: number) => ({ status: "rejected", score, reason });

/** Whole answers, every digit at the same ms, with the given solve times. */
const answers = (answer: string, solveMs: number[]): SprintKeyEvent[] => {
  let t = 0;
  return solveMs.flatMap((ms) => {
    t += ms;
    return [...answer].map((k) => ({ t, k }));
  });
};
/** Keys in order; key i comes gap(i) ms after the key before it (the first one gap(0) after 0). */
const typed = (ks: string[], gap: (i: number) => number): SprintKeyEvent[] => {
  let t = 0;
  return ks.map((k, i) => ({ t: (t += gap(i)), k }));
};
const fill = (n: number, ms: number) => Array<number>(n).fill(ms);
const alternate = (n: number, a: number, b: number) => Array.from({ length: n }, (_, i) => (i % 2 === 0 ? a : b));

/** For ONE: "8" (correct), then "1", Backspace, "8" (correct). Answer times swing a lot, key gaps don't have to. */
const PATTERN = ["8", "1", "Backspace", "8"];
const mixed = (n: number) => Array.from({ length: n }, (_, i) => PATTERN[i % 4]);

describe("answer-time rhythm (20+ correct)", () => {
  test("identical solve times: 19 answers pass, 20 are rejected", () => {
    expect(verify(ONE, answers("8", fill(19, 1000)))).toEqual(ok(19));
    expect(verify(ONE, answers("8", fill(20, 1000)))).toEqual(no("robotic_rhythm", 20));
  });

  test("spread boundary at 0.08 (population stddev / mean)", () => {
    // 1080/920 alternating: mean 1000, stddev 80, spread exactly 0.08.
    expect(verify(ONE, answers("8", alternate(20, 1080, 920)))).toEqual(ok(20));
    expect(verify(ONE, answers("8", alternate(20, 1081, 919)))).toEqual(ok(20));
    expect(verify(ONE, answers("8", alternate(20, 1079, 921)))).toEqual(no("robotic_rhythm", 20));
  });
});

describe("key-gap rhythm (40+ gaps)", () => {
  test("even key gaps: 39 gaps pass, 40 gaps are rejected", () => {
    expect(verify(ONE, typed(mixed(40), () => 500))).toEqual(ok(20));
    expect(verify(ONE, typed(mixed(41), () => 500))).toEqual(no("robotic_rhythm", 21));
  });

  test("spread boundary at 0.08 over the gaps between consecutive keys", () => {
    // Gaps 1..40 alternate 540/460: mean 500, stddev 40, spread exactly 0.08.
    expect(verify(ONE, typed(mixed(41), (i) => (i % 2 === 1 ? 540 : 460)))).toEqual(ok(21));
    expect(verify(ONE, typed(mixed(41), (i) => (i % 2 === 1 ? 541 : 459)))).toEqual(ok(21));
    expect(verify(ONE, typed(mixed(41), (i) => (i % 2 === 1 ? 539 : 461)))).toEqual(no("robotic_rhythm", 21));
  });

  test("runs under 10 correct are never judged", () => {
    const block = ["1", "Backspace", "1", "Backspace", "8"];
    const blocks = (n: number) => Array.from({ length: n }, () => block).flat();
    expect(verify(ONE, typed(blocks(9), () => 500))).toEqual(ok(9));
    expect(verify(ONE, typed(blocks(10), () => 500))).toEqual(no("robotic_rhythm", 10));
  });
});

describe("rule order", () => {
  test("paste, tab and superhuman rules come before robotic_rhythm", () => {
    const robotic = answers("8", fill(20, 1000));
    expect(verify(ONE, robotic, { ...META, pasteAttempts: 1 })).toEqual(no("paste_attempt", 20));
    expect(verify(ONE, robotic, { ...META, tabSwitches: 3 })).toEqual(no("tab_switches", 20));
    expect(verify(ONE, answers("8", fill(20, 200)))).toEqual(no("superhuman_pace", 20));
    expect(verify(THREE, answers("120", fill(20, 149)))).toEqual(no("superhuman_answer", 20));
  });
});

describe("honest runs", () => {
  test("an uneven 60-answer run with default settings is verified", () => {
    const keylog: SprintKeyEvent[] = [];
    let t = 0;
    for (const p of generateSprintProblems("rhythm", 60)) {
      for (const k of String(p.answer)) {
        t += 150 + ((keylog.length * 7) % 13) * 25;
        keylog.push({ t, k });
      }
    }
    expect(t).toBeLessThan(DEFAULT_SPRINT_SETTINGS.durationSec * 1000);
    expect(verify(DEFAULT_SPRINT_SETTINGS, keylog)).toEqual(ok(60));
  });
});

describe("results screen", () => {
  test("robotic_rhythm has its own single sentence, not the generic one or the code", () => {
    const text = rejectReason("robotic_rhythm");
    expect(text).not.toBe(rejectReason("not_a_real_code"));
    expect(text).toMatch(/^[A-Z][^.!?]*\.$/);
    expect(text).not.toMatch(/robotic_rhythm/);
  });
});
