import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, test, vi } from "vitest";
import { generateSprintProblems, type SprintOp, type SprintProblem, type SprintSettings } from "@/lib/sprint";
import * as clientModule from "@/lib/sprint-client";

// Definition of done for the Sprint results screen.

type Solve = { problem: SprintProblem; ms: number };
type Stats = { pb: number | null; last10Avg: number | null };
type Results = {
  RUN_AGAIN_DELAY_MS: number;
  solveTimes: (problems: SprintProblem[], keylog: { t: number; k: string }[], durationMs: number) => Solve[];
  opSpeeds: (solves: Solve[]) => { op: SprintOp; count: number; avgMs: number }[];
  slowestSolves: (solves: Solve[], n?: number) => Solve[];
  formatSeconds: (ms: number) => string;
  scoreDeltas: (score: number, stats: Stats | null) => Stats;
  rejectReason: (code?: string) => string;
  acceptsRunAgain: (e: { key: string; repeat: boolean }, sinceShownMs: number) => boolean;
};

const SRC = fileURLToPath(new URL("../../src", import.meta.url));

function need(p: string): string {
  const file = join(SRC, p);
  expect(existsSync(file), `src/${p} should exist`).toBe(true);
  return file;
}

async function lib(): Promise<Results> {
  const file = need("lib/sprint-results.ts");
  return (await import(/* @vite-ignore */ file)) as Results;
}

/** Loads a TSX module: the tsconfig keeps JSX as is, so it is compiled here. */
const req = createRequire(import.meta.url);
const cache = new Map<string, Record<string, unknown>>();
function loadTsx(file: string): Record<string, unknown> {
  const hit = cache.get(file);
  if (hit) return hit;
  const mod = { exports: {} as Record<string, unknown> };
  cache.set(file, mod.exports);
  const js = ts.transpileModule(readFileSync(file, "utf8"), {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  }).outputText;
  const localRequire = (id: string): unknown => {
    const base = id.startsWith("@/") ? join(SRC, id.slice(2)) : id.startsWith(".") ? join(dirname(file), id) : null;
    if (base === null) return req(id);
    const found = [base, `${base}.ts`, `${base}.tsx`].find((f) => existsSync(f) && statSync(f).isFile());
    if (!found) throw new Error(`can't resolve ${id}`);
    return loadTsx(found);
  };
  new Function("require", "module", "exports", js)(localRequire, mod, mod.exports);
  return mod.exports;
}

function render(props: Record<string, unknown>): { html: string; text: string } {
  const file = need("components/SprintResults.tsx");
  const { createElement } = req("react");
  const { renderToStaticMarkup } = req("react-dom/server");
  const html: string = renderToStaticMarkup(
    createElement(loadTsx(file).default, { solves: [], stats: null, onRunAgain: () => {}, ...props }),
  );
  const text = html
    .replace(/<[^>]*>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ");
  return { html, text };
}

const problem = (index: number, op: SprintOp, display: string): SprintProblem => ({
  index,
  op,
  a: 1,
  b: 1,
  answer: 2,
  display,
});
const solves: Solve[] = [
  { problem: problem(0, "div", "84 ÷ 7"), ms: 4200 },
  { problem: problem(1, "add", "11 + 12"), ms: 1000 },
  { problem: problem(2, "add", "13 + 14"), ms: 2000 },
  { problem: problem(3, "mul", "6 × 70"), ms: 2000 },
  { problem: problem(4, "mul", "8 × 90"), ms: 5300 },
  { problem: problem(5, "add", "15 + 16"), ms: 600 },
];

const CODES = [
  "keylog_too_large",
  "timestamp_out_of_range",
  "timestamps_not_monotonic",
  "paste_attempt",
  "tab_switches",
  "superhuman_answer",
  "superhuman_pace",
];

describe("pure results", () => {
  test("solve times come from the keylog", async () => {
    const { solveTimes } = await lib();
    const fixed: SprintSettings = { durationSec: 30, ops: { add: { aMin: 50, aMax: 50, bMin: 50, bMax: 50 } } };
    const problems = generateSprintProblems("x", 5, fixed);
    const at = (t: number, k: string) => ({ t, k });
    const keylog = [
      at(100, "1"),
      at(200, "0"),
      at(500, "0"),
      at(900, "1"),
      at(1000, "2"),
      at(1100, "Backspace"),
      at(1200, "0"),
      at(2500, "0"),
      at(3000, "1"),
      at(3100, "0"),
      at(30_000, "0"), // too late
    ];
    expect(solveTimes(problems, keylog, 30_000)).toEqual([
      { problem: problems[0], ms: 500 },
      { problem: problems[1], ms: 2000 },
    ]);
    expect(solveTimes(problems, [], 30_000)).toEqual([]);
  });

  test("per-op speed and slowest problems", async () => {
    const { opSpeeds, slowestSolves, formatSeconds } = await lib();
    expect(opSpeeds(solves)).toEqual([
      { op: "add", count: 3, avgMs: 1200 },
      { op: "mul", count: 2, avgMs: 3650 },
      { op: "div", count: 1, avgMs: 4200 },
    ]);
    expect(opSpeeds([])).toEqual([]);
    expect(slowestSolves(solves).map((s) => s.problem.index)).toEqual([4, 0, 2, 3, 1]);
    expect(solves.map((s) => s.problem.index)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(formatSeconds(4200)).toBe("4.2s");
  });

  test("deltas are null when unknown", async () => {
    const { scoreDeltas } = await lib();
    expect(scoreDeltas(42, { pb: 39, last10Avg: 44.4 })).toEqual({ pb: 3, last10Avg: -2.4 });
    expect(scoreDeltas(42, { pb: null, last10Avg: 42 })).toEqual({ pb: null, last10Avg: 0 });
    expect(scoreDeltas(42, null)).toEqual({ pb: null, last10Avg: null });
  });

  test("every reject code reads as plain words, unknown ones get a generic line", async () => {
    const { rejectReason } = await lib();
    const generic = rejectReason("some_new_code");
    expect(generic.length).toBeGreaterThan(0);
    expect(generic).not.toContain("_");
    expect(rejectReason(undefined)).toBe(generic);
    expect(rejectReason("constructor")).toBe(generic);
    for (const code of CODES) {
      expect(rejectReason(code), code).not.toBe(generic);
      expect(rejectReason(code), code).not.toContain("_");
    }
  });

  test("a key held or typed at time up doesn't run again", async () => {
    const { acceptsRunAgain, RUN_AGAIN_DELAY_MS } = await lib();
    expect(RUN_AGAIN_DELAY_MS).toBeGreaterThanOrEqual(300);
    expect(RUN_AGAIN_DELAY_MS).toBeLessThanOrEqual(1500);
    const enter = { key: "Enter", repeat: false };
    expect(acceptsRunAgain(enter, RUN_AGAIN_DELAY_MS)).toBe(true);
    expect(acceptsRunAgain(enter, RUN_AGAIN_DELAY_MS - 1)).toBe(false);
    expect(acceptsRunAgain({ key: "Enter", repeat: true }, 60_000)).toBe(false);
    for (const key of ["1", " ", "Backspace"]) expect(acceptsRunAgain({ key, repeat: false }, 60_000)).toBe(false);
  });
});

describe("stats client", () => {
  type StatsFn = (sb: unknown, preset: string) => Promise<Stats | null>;
  function sprintStats(): StatsFn {
    const fn = (clientModule as unknown as Record<string, unknown>).sprintStats;
    expect(typeof fn, "sprint-client exports sprintStats").toBe("function");
    return fn as StatsFn;
  }
  const fake = (result: unknown) => ({ rpc: vi.fn(async () => result) });

  test("reads pb and last10Avg only", async () => {
    const stats = sprintStats();
    expect(await stats(fake({ data: { pb: { score: 40, runId: "r1", date: "2026-11-30T08:00:00+00:00" }, last10Avg: 35.5, extra: 1 }, error: null }), "zetamac")).toEqual({
      pb: 40,
      last10Avg: 35.5,
    });
    expect(await stats(fake({ data: { pb: "40", last10Avg: null }, error: null }), "zetamac")).toEqual({
      pb: null,
      last10Avg: null,
    });
  });

  test("never throws, and custom runs don't ask", async () => {
    const stats = sprintStats();
    expect(await stats(fake({ data: null, error: new Error("missing") }), "zetamac")).toBeNull();
    expect(await stats(fake({ data: null, error: null }), "zetamac")).toBeNull();
    const broken = {
      rpc: () => {
        throw new Error("offline");
      },
    };
    expect(await stats(broken, "zetamac")).toBeNull();
    const sb = fake({ data: { pb: 40, last10Avg: 35 }, error: null });
    expect(await stats(sb, "custom")).toBeNull();
    expect(sb.rpc).not.toHaveBeenCalled();
  });
});

describe("results screen", () => {
  const verified = { score: 42, status: "verified", isPB: false };

  test("score, deltas, per-op speed and slowest 5", () => {
    const { text } = render({ result: verified, solves, stats: { pb: 39, last10Avg: 44.4 } });
    expect(text).toMatch(/\b42\b/);
    expect(text).toContain("vs PB");
    expect(text).toContain("+3");
    expect(text).toMatch(/vs last 10 avg/);
    expect(text).toContain("−2.4");
    expect(text).toContain("1.2s"); // addition's average
    for (const part of ["8 × 90", "5.3s", "84 ÷ 7", "4.2s", "11 + 12"]) expect(text).toContain(part);
    expect(text).not.toContain("15 + 16"); // the sixth slowest
    expect(text).toContain("Run again");
    expect(text).not.toContain("New PB");
    expect(text).not.toMatch(/unverified/i);
  });

  test("unknown deltas are hidden", () => {
    const none = render({ result: verified, solves, stats: null }).text;
    expect(none).not.toMatch(/vs PB|vs last 10/);
    const half = render({ result: verified, solves, stats: { pb: null, last10Avg: 40 } }).text;
    expect(half).not.toContain("vs PB");
    expect(half).toContain("vs last 10 avg");
  });

  test("New PB has a pencil underline", () => {
    const { html, text } = render({ result: { ...verified, isPB: true } });
    expect(text).toContain("New PB");
    expect(html).toMatch(/(border|decoration)-pencil/);
  });

  test("a rejected run is unverified, with a plain reason", async () => {
    const { rejectReason } = await lib();
    for (const reason of ["tab_switches", "some_new_code"]) {
      const { text } = render({
        result: { score: 42, status: "rejected", reason, isPB: true },
        stats: { pb: 39, last10Avg: 40 },
      });
      expect(text).toMatch(/unverified/i);
      expect(text).toContain(rejectReason(reason));
      expect(text).not.toContain(reason);
      expect(text).not.toContain("New PB");
      expect(text).not.toMatch(/vs PB|vs last 10/);
    }
  });

  test("SprintRoom uses it, and the design rules hold", () => {
    const results = readFileSync(need("components/SprintResults.tsx"), "utf8");
    expect(results).toContain("acceptsRunAgain");
    expect(results).not.toMatch(/gradient|confetti|shadow-|blur-|#[0-9a-fA-F]{6}\b/);
    const room = readFileSync(need("components/SprintRoom.tsx"), "utf8");
    for (const part of ["<SprintResults", "sprintStats(", "solveTimes(", "Try again"]) expect(room, part).toContain(part);
    expect(room).not.toContain("statusLine");
  });
});
