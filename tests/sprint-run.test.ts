import { describe, expect, test } from "vitest";
import { generateSprintProblems, type SprintSettings } from "@/lib/sprint";
import { sprintPace, startSprint } from "@/lib/sprint-client";
import {
  MAX_KEYLOG,
  applyInput,
  cleanKeylog,
  cleanPace,
  clockLabel,
  countdownAt,
  formatDelta,
  newRun,
  paceDelta,
  pressKey,
  spokenProblem,
  statusLine,
  type RunState,
} from "@/lib/sprint-run";

// Every problem is 50 + 50 = 100.
const settings: SprintSettings = { durationSec: 60, ops: { add: { aMin: 50, aMax: 50, bMin: 50, bMax: 50 } } };
const problems = generateSprintProblems("seed", 3, settings);
const MS = 60_000;

const type = (s: RunState, keys: string[], t = 10) => keys.reduce((r, k) => pressKey(r, k, t, problems, MS), s);

describe("pressKey", () => {
  test("returns the same state when a key doesn't count", () => {
    const s = newRun();
    for (const [k, t] of [
      ["x", 1],
      ["", 1],
      ["1\n", 1],
      ["Backspace", 1],
      ["1", NaN],
      ["1", -0.5],
      ["1", MS],
    ] as const) {
      expect(pressKey(s, k, t, problems, MS)).toBe(s);
    }
    expect(pressKey(s, "1", 1, [], MS)).toBe(s);
  });

  test("the last fraction of a millisecond before the deadline still counts", () => {
    expect(pressKey(newRun(), "1", MS - 0.1, problems, MS).keylog).toEqual([{ t: MS - 1, k: "1" }]);
  });

  test("time never goes back", () => {
    const s = pressKey(type(newRun(), ["1"], 50), "0", 20, problems, MS);
    expect(s.keylog.map((e) => e.t)).toEqual([50, 50]);
  });

  test("stops at 13 digits, and Backspace still works there", () => {
    const full = type(newRun(), Array(14).fill("9"));
    expect(full.value).toHaveLength(13);
    expect(full.keylog).toHaveLength(13);
    expect(type(full, ["Backspace"]).value).toHaveLength(12);
  });

  test("leading zeros don't solve", () => {
    expect(type(newRun(), ["0", "1", "0", "0"])).toMatchObject({ index: 0, score: 0, value: "0100" });
  });

  test("stops after the last problem and at the key limit", () => {
    const done = type(newRun(), [..."100100100"]);
    expect(done).toMatchObject({ index: 3, score: 3, value: "" });
    expect(type(done, ["1"])).toBe(done);

    const nearly: RunState = { ...newRun(), keylog: Array.from({ length: MAX_KEYLOG - 1 }, () => ({ t: 1, k: "1" })) };
    const full = type(nearly, ["1"]);
    expect(full.keylog).toHaveLength(MAX_KEYLOG);
    expect(type(full, ["0"])).toBe(full);
  });
});

describe("applyInput", () => {
  const keys = (s: RunState) => s.keylog.map((e) => e.k).join(" ");

  test("no change logs nothing", () => {
    const s = type(newRun(), ["1"]);
    expect(applyInput(s, "1", 20, problems, MS)).toBe(s);
    expect(applyInput(s, "1x", 20, problems, MS)).toBe(s);
  });

  test("select-all and replace, then clear", () => {
    const s = applyInput(type(newRun(), ["2", "3"]), "7", 20, problems, MS);
    expect(s.value).toBe("7");
    expect(keys(s)).toBe("2 3 Backspace Backspace 7");
    expect(keys(applyInput(s, "", 30, problems, MS))).toBe("2 3 Backspace Backspace 7 Backspace");
  });

  test("a mid-text edit that solves replays the same", () => {
    const s = applyInput(type(newRun(), ["1", "2", "0", "0"]), "100", 20, problems, MS);
    expect(s).toMatchObject({ index: 1, score: 1, value: "" });
    expect(s.keylog.reduce((r, e) => pressKey(r, e.k, e.t, problems, MS), newRun())).toEqual(s);
  });

  test("solves at most one problem at a time", () => {
    expect(applyInput(newRun(), "100100", 20, problems, MS)).toMatchObject({ index: 1, score: 1, value: "" });
  });

  test("nothing from the deadline on", () => {
    const s = type(newRun(), ["1", "0"]);
    expect(applyInput(s, "100", MS, problems, MS)).toBe(s);
  });
});

test("cleanKeylog returns fresh entries with only t and k", () => {
  const raw = [{ t: 1, k: "1", extra: true }, { t: 2, k: 3 }, { t: MS - 1, k: "Backspace" }];
  const out = cleanKeylog(raw, MS);
  expect(out).toEqual([
    { t: 1, k: "1" },
    { t: MS - 1, k: "Backspace" },
  ]);
  expect(out[0]).not.toBe(raw[0]);
});

describe("pace", () => {
  test("cleanPace rejects wrong lengths, negatives, infinities and holes", () => {
    expect(cleanPace([0, 1, 2], 2)).toEqual([0, 1, 2]);
    for (const bad of [[0, 1], [0, 1, 2, 3], [0, -1, 2], [0, Infinity, 2], new Array(3), { length: 3 }]) {
      expect(cleanPace(bad, 2)).toBeNull();
    }
  });

  test("paceDelta clamps the second and is never -0", () => {
    const pace = [0, 1.4, 3];
    expect(paceDelta(1, pace, 1000)).toBe(0);
    expect(Object.is(paceDelta(1, pace, 1000), -0)).toBe(false);
    expect(paceDelta(2, pace, -5)).toBe(2);
    expect(paceDelta(2, pace, NaN)).toBe(2);
    expect(paceDelta(2, pace, 60_000)).toBe(-1);
  });

  test("formatDelta uses a real minus sign", () => {
    expect([12, -12, 0, -0].map(formatDelta)).toEqual(["+12", "−12", "0", "0"]);
  });
});

test("clock and countdown treat bad elapsed times as 0", () => {
  for (const bad of [NaN, Infinity, -1]) {
    expect(clockLabel(bad, MS)).toBe("1:00");
    expect(countdownAt(bad)).toBe(3);
  }
  expect(clockLabel(1, MS)).toBe("1:00");
  expect(clockLabel(MS - 1, MS)).toBe("0:01");
  expect(countdownAt(9999)).toBe(0);
});

test("status line", () => {
  expect(statusLine("verified", false)).toBe("Verified.");
  expect(statusLine("verified", true)).toBe("Verified. Personal best.");
  expect(statusLine("pending", false)).toBe("Being checked.");
  expect(statusLine("rejected", true)).toBe("This run didn't count.");
  expect(statusLine("expired", false)).toBe("This run expired.");
});

test("spoken problem", () => {
  expect(spokenProblem(problems[0])).toBe("50 plus 50");
});

describe("client", () => {
  type Sb = Parameters<typeof startSprint>[0];

  test("an invoke error gives the code from the response body, else its message", async () => {
    const failing = (body: string) =>
      ({
        functions: {
          invoke: async () => ({
            data: null,
            error: Object.assign(new Error("non-2xx"), { context: new Response(body, { status: 429 }) }),
          }),
        },
      }) as unknown as Sb;
    await expect(startSprint(failing('{"error":"rate_limited"}'), { preset: "zetamac" })).rejects.toThrow("rate_limited");
    await expect(startSprint(failing('{"message":"no_access"}'), { preset: "zetamac" })).rejects.toThrow("no_access");
    await expect(startSprint(failing("oops"), { preset: "zetamac" })).rejects.toThrow("non-2xx");
  });

  test("pace sends settings only for custom runs", async () => {
    const calls: unknown[] = [];
    const sb = {
      rpc: async (_: string, args: unknown) => {
        calls.push(args);
        return { data: null, error: null };
      },
    } as unknown as Sb;
    await sprintPace(sb, { preset: "zetamac", settings });
    await sprintPace(sb, { preset: "custom", settings, against: "rival" });
    expect(calls).toEqual([
      { p_preset: "zetamac", p_against: "pb", p_settings: null },
      { p_preset: "custom", p_against: "rival", p_settings: settings },
    ]);
  });
});
