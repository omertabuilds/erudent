import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test, vi } from "vitest";
import { DEFAULT_SPRINT_SETTINGS, generateSprintProblems, type SprintProblem, type SprintSettings } from "@/lib/sprint";

// Definition of done for the Sprint run screen.

type Key = { t: number; k: string };
type State = { index: number; value: string; score: number; keylog: Key[] };
type RunModule = {
  MAX_KEYLOG: number;
  newRun: () => State;
  pressKey: (s: State, k: string, t: number, problems: SprintProblem[], durationMs: number) => State;
  applyInput: (s: State, raw: string, t: number, problems: SprintProblem[], durationMs: number) => State;
  cleanKeylog: (raw: unknown, durationMs: number) => Key[];
  cleanPace: (raw: unknown, durationSec: number) => number[] | null;
  paceDelta: (score: number, pace: number[] | null, elapsedMs: number) => number | null;
  formatDelta: (delta: number) => string;
  clockLabel: (elapsedMs: number, durationMs: number) => string;
  countdownAt: (elapsedMs: number) => number;
};
type ClientModule = {
  startSprint: (sb: unknown, a: { preset: string; settings?: SprintSettings }) => Promise<Record<string, unknown>>;
  submitSprint: (sb: unknown, a: Record<string, unknown>) => Promise<Record<string, unknown>>;
  sprintPace: (sb: unknown, a: { preset: string; settings: SprintSettings }) => Promise<number[] | null>;
};

const SRC = fileURLToPath(new URL("../../src", import.meta.url));
const path = (p: string) => join(SRC, p);

function source(p: string): string {
  expect(existsSync(path(p)), `src/${p} should exist`).toBe(true);
  return readFileSync(path(p), "utf8");
}

async function load<T>(p: string): Promise<T> {
  const file = path(p);
  expect(existsSync(file), `src/${p} should exist`).toBe(true);
  return (await import(/* @vite-ignore */ file)) as T;
}
const run = () => load<RunModule>("lib/sprint-run.ts");
const client = () => load<ClientModule>("lib/sprint-client.ts");

// Every problem is 50 + 50 = 100.
const fixed: SprintSettings = { durationSec: 120, ops: { add: { aMin: 50, aMax: 50, bMin: 50, bMax: 50 } } };
const problems = generateSprintProblems("x", 20, fixed);
const MS = 120_000;

describe("keylog and scoring", () => {
  test("logs each key and moves on the instant the answer is in", async () => {
    const { newRun, pressKey } = await run();
    const first = newRun();
    expect(first).toEqual({ index: 0, value: "", score: 0, keylog: [] });
    let s = pressKey(first, "1", 10.7, problems, MS);
    s = pressKey(s, "2", 20, problems, MS);
    s = pressKey(s, "Backspace", 30, problems, MS);
    s = pressKey(s, "0", 40, problems, MS);
    expect(s).toMatchObject({ index: 0, value: "10", score: 0 });
    s = pressKey(s, "0", 50, problems, MS);
    expect(s).toEqual({
      index: 1,
      value: "",
      score: 1,
      keylog: [
        { t: 10, k: "1" },
        { t: 20, k: "2" },
        { t: 30, k: "Backspace" },
        { t: 40, k: "0" },
        { t: 50, k: "0" },
      ],
    });
    expect(first.keylog).toEqual([]);
  });

  test("ignores bad keys, bad times, an empty Backspace and anything from the deadline on", async () => {
    const { newRun, pressKey } = await run();
    const bad: [string, number][] = [
      ["a", 5],
      ["12", 5],
      ["Enter", 5],
      ["Backspace", 5],
      ["1", NaN],
      ["1", Infinity],
      ["1", -1],
      ["1", MS],
      ["1", MS + 1],
    ];
    for (const [k, t] of bad) expect(pressKey(newRun(), k, t, problems, MS), `${k} at ${t}`).toEqual(newRun());
    expect(pressKey(newRun(), "1", MS - 1, problems, MS).keylog).toEqual([{ t: MS - 1, k: "1" }]);
  });

  test("stops at 5000 keys", async () => {
    const { MAX_KEYLOG, newRun, pressKey, cleanKeylog } = await run();
    expect(MAX_KEYLOG).toBe(5000);
    const full: State = { ...newRun(), keylog: Array.from({ length: 5000 }, (_, i) => ({ t: i, k: "1" })) };
    const after = pressKey(full, "1", 6000, problems, MS);
    expect(after.keylog).toHaveLength(5000);
    expect(after.value).toBe("");
    expect(cleanKeylog([...full.keylog, { t: 6000, k: "1" }], MS)).toHaveLength(5000);
  });

  test("turns field changes into keys that replay the same", async () => {
    const { newRun, applyInput, pressKey } = await run();
    let s = applyInput(newRun(), "1", 10, problems, MS);
    s = applyInput(s, "12x", 20, problems, MS);
    expect(s.value).toBe("12");
    s = applyInput(s, "10", 30, problems, MS);
    expect(s.keylog.map((e) => e.k)).toEqual(["1", "2", "Backspace", "0"]);
    s = applyInput(s, "100", 40, problems, MS);
    expect(s).toMatchObject({ index: 1, score: 1, value: "" });
    s = applyInput(s, "1007", 50, problems, MS); // solved at 100: the rest is dropped
    expect(s).toMatchObject({ index: 2, score: 2, value: "" });
    const replayed = s.keylog.reduce((r, e) => pressKey(r, e.k, e.t, problems, MS), newRun());
    expect(replayed).toEqual(s);
  });

  test("keeps only valid, finite, integer keylog data", async () => {
    const { cleanKeylog } = await run();
    const raw: unknown[] = [
      { t: 0, k: "1" },
      { t: 1.5, k: "1" },
      { t: NaN, k: "1" },
      { t: Infinity, k: "1" },
      { t: -1, k: "1" },
      { t: "3", k: "1" },
      { t: 4, k: "x" },
      { t: 5 },
      null,
      7,
      { t: 6, k: "Backspace" },
      { t: MS, k: "1" },
    ];
    expect(cleanKeylog(raw, MS)).toEqual([
      { t: 0, k: "1" },
      { t: 6, k: "Backspace" },
    ]);
    expect(cleanKeylog(null, MS)).toEqual([]);
  });
});

describe("pace and clock", () => {
  const pace = Array.from({ length: 121 }, (_, i) => i / 2);

  test("pace delta", async () => {
    const { paceDelta, formatDelta, cleanPace } = await run();
    expect(paceDelta(3, pace, 10_400)).toBe(-2);
    expect(paceDelta(8, pace, 10_400)).toBe(3);
    expect(paceDelta(60, pace, 999_999)).toBe(0);
    expect(paceDelta(3, null, 1000)).toBeNull();
    expect(formatDelta(3)).toBe("+3");
    expect(formatDelta(-2)).toBe("−2");
    expect(formatDelta(0)).toBe("0");
    expect(cleanPace(pace, 120)).toEqual(pace);
    for (const bad of [null, "x", [], pace.slice(1), [...pace.slice(1), NaN], [...pace.slice(1), "1"]]) {
      expect(cleanPace(bad, 120)).toBeNull();
    }
  });

  test("countdown clock and 3-2-1", async () => {
    const { clockLabel, countdownAt } = await run();
    expect([0, 60_000, 119_001, 120_000, 130_000].map((ms) => clockLabel(ms, MS))).toEqual([
      "2:00",
      "1:00",
      "0:01",
      "0:00",
      "0:00",
    ]);
    expect([0, 999, 1000, 2000, 2999, 3000].map(countdownAt)).toEqual([3, 3, 2, 1, 1, 0]);
  });
});

describe("backend client", () => {
  const started = { runId: "r1", seed: "s1", settings: DEFAULT_SPRINT_SETTINGS, startedAt: "2026-12-01T00:00:00Z" };
  const fake = (result: unknown) => ({
    functions: { invoke: vi.fn(async () => result) },
    rpc: vi.fn(async () => result),
  });

  test("start", async () => {
    const { startSprint } = await client();
    const sb = fake({ data: started, error: null });
    expect(await startSprint(sb, { preset: "zetamac" })).toEqual(started);
    expect(sb.functions.invoke).toHaveBeenCalledWith("sprint", { body: { action: "start", preset: "zetamac" } });
    await expect(startSprint(fake({ data: null, error: new Error("rate_limited") }), { preset: "zetamac" })).rejects.toThrow(
      "rate_limited",
    );
    await expect(startSprint(fake({ data: {}, error: null }), { preset: "zetamac" })).rejects.toThrow();
  });

  test("submit", async () => {
    const { submitSprint } = await client();
    const result = { score: 4, status: "verified", isPB: true };
    const sb = fake({ data: result, error: null });
    const payload = {
      runId: "r1",
      keylog: [{ t: 1, k: "1" }],
      clientMeta: { tabSwitches: 1, pasteAttempts: 2, userAgent: "test" },
    };
    expect(await submitSprint(sb, payload)).toMatchObject(result);
    expect(sb.functions.invoke).toHaveBeenCalledWith("sprint", { body: { action: "submit", ...payload } });
    await expect(submitSprint(fake({ data: null, error: new Error("boom") }), payload)).rejects.toThrow("boom");
  });

  test("pace never throws", async () => {
    const { sprintPace } = await client();
    const args = { preset: "zetamac", settings: DEFAULT_SPRINT_SETTINGS };
    const pace = Array.from({ length: 121 }, (_, i) => i);
    const sb = fake({ data: pace, error: null });
    expect(await sprintPace(sb, args)).toEqual(pace);
    expect(sb.rpc).toHaveBeenCalledWith("sprint_pace", expect.objectContaining({ p_preset: "zetamac" }));
    expect(await sprintPace(fake({ data: null, error: null }), args)).toBeNull();
    expect(await sprintPace(fake({ data: [1, 2], error: null }), args)).toBeNull();
    expect(await sprintPace(fake({ data: null, error: new Error("missing") }), args)).toBeNull();
    const broken = {
      rpc: () => {
        throw new Error("offline");
      },
    };
    expect(await sprintPace(broken, args)).toBeNull();
  });

  test("no other file calls the sprint backend (erudent.ts wrappers aside)", () => {
    source("lib/sprint-client.ts");
    const callers = readdirSync(SRC, { recursive: true, encoding: "utf8" })
      .filter((f) => /\.tsx?$/.test(f))
      .filter((f) => /functions\s*\.invoke\(\s*["']sprint["']|["']sprint_pace["']/.test(readFileSync(path(f), "utf8")))
      .filter((f) => f !== join("lib", "sprint-client.ts") && f !== join("lib", "erudent.ts"));
    expect(callers).toEqual([]);
  });
});

describe("screen", () => {
  test("/sprint is for players and uses the practice shell", () => {
    const page = source("app/sprint/page.tsx");
    expect(page).toMatch(/requirePlayer\(["']\/sprint["']\)/);
    for (const part of ["SprintRoom", "SiteHeaderView", "SiteFooter"]) expect(page).toContain(`<${part}`);
  });

  test("the room wires up input, anti-cheat, abandon and the design tokens", () => {
    const room = source("components/SprintRoom.tsx");
    for (const part of [
      "@/lib/sprint-client",
      "@/lib/sprint-run",
      "generateSprintProblems",
      "friendlyError",
      "inputMode=\"numeric\"",
      "onPaste",
      "visibilitychange",
      "Escape",
      "pencil",
      "invisible",
    ]) {
      expect(room, part).toContain(part);
    }
    expect(room).not.toMatch(/gradient|window\.confirm/);
    expect(room).not.toMatch(/#[0-9a-fA-F]{6}\b/);
  });
});
