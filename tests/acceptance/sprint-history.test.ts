import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, test, vi } from "vitest";
import * as clientModule from "@/lib/sprint-client";

// Definition of done for the Sprint history screen.

type Run = {
  id: string;
  score: number;
  preset: string;
  duration_sec: number;
  started_at: string;
  ended_at: string | null;
  status: string;
  reject_reason: string | null;
};

const SRC = fileURLToPath(new URL("../../src", import.meta.url));

function need(p: string): string {
  const file = join(SRC, p);
  expect(existsSync(file), `src/${p} should exist`).toBe(true);
  return file;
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
    if (id === "next/link") {
      const { createElement } = req("react");
      return {
        __esModule: true,
        default: ({ href, className, children }: Record<string, unknown>) =>
          createElement("a", { href, className }, children),
      };
    }
    const base = id.startsWith("@/") ? join(SRC, id.slice(2)) : id.startsWith(".") ? join(dirname(file), id) : null;
    if (base === null) return req(id);
    const found = [base, `${base}.ts`, `${base}.tsx`].find((f) => existsSync(f) && statSync(f).isFile());
    if (!found) throw new Error(`can't resolve ${id}`);
    return loadTsx(found);
  };
  new Function("require", "module", "exports", js)(localRequire, mod, mod.exports);
  return mod.exports;
}

const NOW = Date.parse("2026-12-01T12:00:00Z");

function render(props: Record<string, unknown>): string {
  const view = loadTsx(need("components/SprintHistory.tsx")).SprintHistoryView;
  expect(typeof view, "SprintHistory exports SprintHistoryView").toBe("function");
  const { createElement } = req("react");
  const { renderToStaticMarkup } = req("react-dom/server");
  const html: string = renderToStaticMarkup(createElement(view, { runs: [], stats: null, now: NOW, ...props }));
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/&#x27;|’/g, "'")
    .replace(/\s+/g, " ");
}

const run = (id: string, score: number, started_at: string, ended_at: string | null, extra: Partial<Run> = {}): Run => ({
  id,
  score,
  preset: "zetamac",
  duration_sec: 120,
  started_at,
  ended_at,
  status: "verified",
  reject_reason: null,
  ...extra,
});

// Ended 10:00 UTC, written with an offset; no end, started 11:00; started first but ended 12:00.
const a = run("a", 841, "2026-11-30T09:00:00+00:00", "2026-11-30T15:00:00+05:00");
const b = run("b", 857, "2026-11-30T11:00:00+00:00", null);
const c = run("c", 863, "2026-11-30T08:00:00+00:00", "2026-11-30T12:00:00+00:00");

describe("order", () => {
  test("newest first by ended_at, or started_at when it is null", async () => {
    const file = need("lib/sprint-history.ts");
    const { newestFirst } = (await import(/* @vite-ignore */ file)) as { newestFirst: (runs: Run[]) => Run[] };
    const input = [a, b, c];
    expect(newestFirst(input).map((r) => r.id)).toEqual(["c", "b", "a"]);
    expect(input.map((r) => r.id)).toEqual(["a", "b", "c"]);
    expect(newestFirst([])).toEqual([]);
  });

  test("the screen lists runs in that order", () => {
    const text = render({ runs: [a, b, c] });
    const at = ["863", "857", "841"].map((s) => text.indexOf(s));
    expect(at[0]).toBeGreaterThanOrEqual(0);
    expect(at[1]).toBeGreaterThan(at[0]);
    expect(at[2]).toBeGreaterThan(at[1]);
  });
});

describe("stats client", () => {
  type StatsFn = (sb: unknown) => Promise<unknown>;
  function historyStats(): StatsFn {
    const fn = (clientModule as unknown as Record<string, unknown>).sprintHistoryStats;
    expect(typeof fn, "sprint-client exports sprintHistoryStats").toBe("function");
    return fn as StatsFn;
  }
  const fake = (result: unknown) => ({ rpc: vi.fn(async () => result) });

  test("reads pb, last10Avg and total; sprintStats is unchanged", async () => {
    const stats = historyStats();
    const data = { pb: 40, last10Avg: 35.5, total: 12, extra: 1 };
    const sb = fake({ data, error: null });
    expect(await stats(sb)).toEqual({ pb: 40, last10Avg: 35.5, total: 12 });
    expect((sb.rpc.mock.calls as unknown[][])[0][0]).toBe("sprint_stats");
    expect(await stats(fake({ data: { pb: "40", last10Avg: null }, error: null }))).toEqual({
      pb: null,
      last10Avg: null,
      total: null,
    });
    const old = clientModule.sprintStats as unknown as (sb: unknown, preset: string) => Promise<unknown>;
    expect(await old(fake({ data: { ...data, pb: { score: 40, runId: "r1", date: "2026-11-30T08:00:00+00:00" } }, error: null }), "zetamac")).toEqual({ pb: 40, last10Avg: 35.5 });
    expect(await old(fake({ data, error: null }), "custom")).toBeNull();
  });

  test("never throws", async () => {
    const stats = historyStats();
    expect(await stats(fake({ data: null, error: new Error("missing") }))).toBeNull();
    expect(await stats(fake({ data: null, error: null }))).toBeNull();
    const broken = {
      rpc: () => {
        throw new Error("offline");
      },
    };
    expect(await stats(broken)).toBeNull();
  });
});

describe("history screen", () => {
  test("shows known stats and hides unknown ones", () => {
    const all = render({ runs: [a], stats: { pb: 940, last10Avg: 35.46, total: 512 } });
    expect(all).toContain("PB");
    expect(all).toContain("940");
    expect(all).toMatch(/last 10 avg/i);
    expect(all).toContain("35.5");
    expect(all).not.toContain("35.46");
    expect(all).toContain("512");
    const none = render({ runs: [a], stats: null });
    expect(none).not.toMatch(/PB|last 10 avg/i);
    const half = render({ runs: [a], stats: { pb: null, last10Avg: 30, total: null } });
    expect(half).not.toContain("PB");
    expect(half).toMatch(/last 10 avg/i);
  });

  test("a status per run, and no raw codes or scores that don't exist yet", () => {
    const text = render({
      runs: [
        run("r", 741, a.started_at, a.ended_at, { status: "rejected", reject_reason: "tab_switches" }),
        run("p", 742, a.started_at, null, { status: "pending" }),
        run("e", 743, a.started_at, a.ended_at, { status: "expired" }),
      ],
    });
    expect(text).toMatch(/unverified/i);
    expect(text).toContain("741");
    expect(text).not.toContain("tab_switches");
    expect(text).toMatch(/being checked/i);
    expect(text).not.toContain("742");
    expect(text).toMatch(/expired/i);
    expect(text).not.toContain("743");
  });

  test("empty and failed loads read differently", () => {
    const empty = render({ runs: [] });
    expect(empty).toMatch(/no runs yet/i);
    expect(empty).not.toMatch(/couldn't load/i);
    const failed = render({ runs: null });
    expect(failed).toMatch(/couldn't load/i);
    expect(failed).not.toMatch(/no runs yet/i);
  });

  test("the page is for players, uses the history stats, and the design rules hold", () => {
    const page = readFileSync(need("app/sprint/history/page.tsx"), "utf8");
    const view = readFileSync(need("components/SprintHistory.tsx"), "utf8");
    expect(page).toMatch(/requirePlayer\(\s*["']\/sprint\/history["']/);
    expect(page + view).toContain("sprintHistoryStats(");
    expect(page + view).not.toMatch(/gradient|confetti|shadow-|blur-|#[0-9a-fA-F]{6}\b/);
  });
});
