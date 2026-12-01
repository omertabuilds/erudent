import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, test } from "vitest";

// Definition of done for the Sprint history screen.

type Run = { id: string; date: string; score: number; preset: string; status: string };
type Point = { elo: number; at: string };
type Stats = { pb: number | null; last10Avg: number | null; total: number };
type Row = Record<string, string | number>;

type ClientModule = {
  sprintHistory: (sb: unknown, a: { page: number }) => Promise<{ runs: Run[]; hasMore: boolean }>;
  sprintTrend: (sb: unknown) => Promise<Run[]>;
  sprintStats: (sb: unknown) => Promise<Stats>;
};
type HistoryModule = {
  scoreSeries: (runs: Run[]) => Point[];
  statusLabel: (s: string) => string;
  presetLabel: (p: string) => string;
  scoreLabel: (r: Run) => string;
  runDate: (iso: string) => string;
  statTiles: (s: Stats) => { k: string; v: string }[];
};

const SRC = fileURLToPath(new URL("../../src", import.meta.url));
const path = (p: string) => join(SRC, p);
const nodeRequire = createRequire(import.meta.url);

function source(p: string): string {
  expect(existsSync(path(p)), `src/${p} should exist`).toBe(true);
  return readFileSync(path(p), "utf8");
}

async function load<T>(p: string, names: string[]): Promise<T> {
  const file = path(p);
  expect(existsSync(file), `src/${p} should exist`).toBe(true);
  const mod = (await import(/* @vite-ignore */ file)) as Record<string, unknown>;
  for (const name of names) expect(typeof mod[name], `${name} in src/${p}`).toBe("function");
  return mod as T;
}
const client = () => load<ClientModule>("lib/sprint-client.ts", ["sprintHistory", "sprintTrend", "sprintStats"]);
const history = () =>
  load<HistoryModule>("lib/sprint-history.ts", [
    "scoreSeries",
    "statusLabel",
    "presetLabel",
    "scoreLabel",
    "runDate",
    "statTiles",
  ]);

/** Minutes after a fixed start, so a higher n is a later run. */
const at = (n: number) => new Date(Date.UTC(2026, 10, 1) + n * 60_000).toISOString();
const row = (n: number, over: Row = {}): Row => ({
  id: `r${String(n).padStart(3, "0")}`,
  user_id: "me",
  seed: "s",
  keylog: "private",
  score: n,
  preset: "zetamac",
  status: "verified",
  started_at: at(n),
  ...over,
});
const run = (n: number, over: Partial<Run> = {}): Run => ({
  id: `r${n}`,
  date: at(n),
  score: n,
  preset: "zetamac",
  status: "verified",
  ...over,
});

/** Just enough of a supabase table: select, eq, order, limit, range. */
function fakeDb(rows: Row[], fail?: string) {
  const selected: string[] = [];
  const from = (table: string) => {
    let out = [...rows];
    const sorts: { col: string; up: boolean }[] = [];
    let cols: string[] = [];
    let window: [number, number] | null = null;
    let count = false;
    let head = false;
    const result = () => {
      if (fail) return { data: null, error: { message: fail }, count: null };
      const total = out.length;
      out.sort((a, b) => {
        for (const { col, up } of sorts) {
          if (a[col] === b[col]) continue;
          return a[col] < b[col] === up ? -1 : 1;
        }
        return 0;
      });
      if (window) out = out.slice(window[0], window[1] + 1);
      const data = out.map((r) =>
        Object.fromEntries(
          cols.map((c) => {
            const [alias, col] = c.includes(":") ? c.split(":") : [c, c];
            return [alias, r[col]];
          }),
        ),
      );
      return { data: head ? null : data, error: null, count: count ? total : null };
    };
    const q = {
      select(list = "*", opts: { count?: string; head?: boolean } = {}) {
        expect(table).toBe("sprint_runs");
        selected.push(list);
        cols = list.split(",").map((c) => c.trim());
        count = opts.count === "exact";
        head = opts.head === true;
        return q;
      },
      eq(col: string, v: unknown) {
        out = out.filter((r) => r[col] === v);
        return q;
      },
      order(col: string, opts: { ascending?: boolean } = {}) {
        sorts.push({ col, up: opts.ascending !== false });
        return q;
      },
      limit(n: number) {
        window = [0, n - 1];
        return q;
      },
      range(a: number, b: number) {
        window = [a, b];
        return q;
      },
      then(ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) {
        return Promise.resolve().then(result).then(ok, bad);
      },
    };
    return q;
  };
  return { sb: { from }, selected };
}

describe("history data", () => {
  test("pages of 20, newest first, any status or preset, with a next-page flag", async () => {
    const { sprintHistory } = await client();
    const rows = Array.from({ length: 41 }, (_, i) => row(i));
    rows[40] = row(40, { status: "rejected", preset: "custom" });
    const { sb, selected } = fakeDb(rows);
    const first = await sprintHistory(sb, { page: 0 });
    expect(first.hasMore).toBe(true);
    expect(first.runs).toHaveLength(20);
    expect(first.runs[0]).toEqual({ id: "r040", date: at(40), score: 40, preset: "custom", status: "rejected" });
    expect(first.runs[19].score).toBe(21);
    const second = await sprintHistory(sb, { page: 1 });
    expect(second.hasMore).toBe(true);
    expect(second.runs.map((r) => r.score)).toEqual(Array.from({ length: 20 }, (_, i) => 20 - i));
    const third = await sprintHistory(sb, { page: 2 });
    expect(third.hasMore).toBe(false);
    expect(third.runs.map((r) => r.score)).toEqual([0]);
    for (const list of selected) expect(list).not.toMatch(/\*|keylog|seed/);
  });

  test("exactly one full page has no next page", async () => {
    const { sprintHistory } = await client();
    const page = await sprintHistory(fakeDb(Array.from({ length: 20 }, (_, i) => row(i))).sb, { page: 0 });
    expect(page.runs).toHaveLength(20);
    expect(page.hasMore).toBe(false);
  });

  test("stats and trend count verified zetamac runs only", async () => {
    const { sprintStats, sprintTrend } = await client();
    const others = [
      row(901, { preset: "custom" }),
      row(902, { status: "rejected" }),
      row(903, { status: "pending" }),
      row(904, { status: "expired" }),
    ];
    const few = [...Array.from({ length: 12 }, (_, i) => row(i, { score: i === 0 ? 80 : i })), ...others];
    // The latest ten score 2..11; the best is older than those.
    expect(await sprintStats(fakeDb(few).sb)).toEqual({ pb: 80, last10Avg: 6.5, total: 12 });
    expect(await sprintStats(fakeDb(others).sb)).toEqual({ pb: null, last10Avg: null, total: 0 });
    const many = [...Array.from({ length: 60 }, (_, i) => row(i)), ...others];
    const trend = await sprintTrend(fakeDb(many).sb);
    expect(trend.map((r) => r.score).sort((a, b) => a - b)).toEqual(Array.from({ length: 50 }, (_, i) => i + 10));
  });

  test("errors reach the screen", async () => {
    const { sprintHistory, sprintStats, sprintTrend } = await client();
    const { sb } = fakeDb([], "boom");
    await expect(sprintHistory(sb, { page: 0 })).rejects.toThrow("boom");
    await expect(sprintStats(sb)).rejects.toThrow("boom");
    await expect(sprintTrend(sb)).rejects.toThrow("boom");
  });
});

describe("series and formatting", () => {
  test("score series: verified zetamac runs, oldest first, the latest 50", async () => {
    const { scoreSeries } = await history();
    const runs = [
      run(99, { preset: "custom" }),
      run(98, { status: "rejected" }),
      run(97, { status: "pending" }),
      run(96, { status: "expired" }),
      ...Array.from({ length: 60 }, (_, i) => run(59 - i)),
    ];
    const before = JSON.stringify(runs);
    const series = scoreSeries(runs);
    expect(series).toHaveLength(50);
    expect(series[0]).toEqual({ elo: 10, at: at(10) });
    expect(series[49]).toEqual({ elo: 59, at: at(59) });
    expect(JSON.stringify(runs)).toBe(before);
    expect(scoreSeries([])).toEqual([]);
  });

  test("words", async () => {
    const { statusLabel, presetLabel, scoreLabel, runDate } = await history();
    expect(["verified", "rejected", "expired", "pending"].map(statusLabel)).toEqual([
      "Verified",
      "Unverified",
      "Expired",
      "Pending",
    ]);
    expect(["zetamac", "custom"].map(presetLabel)).toEqual(["Standard", "Custom"]);
    expect(["verified", "rejected", "expired", "pending"].map((status) => scoreLabel(run(42, { status })))).toEqual([
      "42",
      "42",
      "—",
      "—",
    ]);
    expect(runDate("2026-11-30T23:30:00Z")).toBe("30 Nov 2026");
  });

  test("stat tiles", async () => {
    const { statTiles } = await history();
    expect(statTiles({ pb: 61, last10Avg: 52.345, total: 1234 })).toEqual([
      { k: "Personal best", v: "61" },
      { k: "Last 10 average", v: "52.3" },
      { k: "Verified runs", v: "1,234" },
    ]);
    expect(statTiles({ pb: null, last10Avg: null, total: 0 }).map((t) => t.v)).toEqual(["—", "—", "0"]);
  });
});

/** Compiles a source file (and any "@/" imports) to CommonJS, because tsconfig keeps JSX as is. */
function compile(file: string): Record<string, unknown> {
  const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
    fileName: file,
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  });
  const exported: Record<string, unknown> = {};
  const req = (id: string): unknown => {
    if (!id.startsWith("@/")) return nodeRequire(id);
    const base = path(id.slice(2));
    return compile([`${base}.tsx`, `${base}.ts`].find((f) => existsSync(f)) ?? base);
  };
  new Function("require", "exports", outputText)(req, exported);
  return exported;
}

function renderChart(props: Record<string, unknown>): string {
  const { createElement } = nodeRequire("react");
  const { renderToStaticMarkup } = nodeRequire("react-dom/server");
  return renderToStaticMarkup(createElement(compile(path("components/EloChart.tsx")).default, props)) as string;
}

describe("chart", () => {
  const points: Point[] = [
    { elo: 1000, at: "2026-11-16T00:00:00Z" },
    { elo: 1020, at: "2026-11-17T00:00:00Z" },
    { elo: 1012, at: "2026-11-18T00:00:00Z" },
  ];
  const sprint = {
    next: null,
    title: "Score",
    unit: ["verified run", "verified runs"],
    aria: "Score trend for tests",
    empty: "No line yet.",
  };

  test("the profile's Elo chart is unchanged", () => {
    expect(renderChart({ points: [], next: null })).toBe(
      '<section aria-labelledby="elo-title" class="rounded-(--radius-lg) border border-line p-5">' +
        '<h2 id="elo-title" class="font-mono text-[10px] tracking-[0.14em] text-[#6e6a62] uppercase">Elo</h2>' +
        '<p class="mt-4 text-[14px] text-text-muted">The Elo line starts after the first rated duel.</p></section>',
    );
    const html = renderChart({ points, next: { tier: 4, name: "Savant", elo: 1100 } });
    expect(html).toContain('<h2 id="elo-title" class="font-normal">Elo · last 2 rated duels</h2>');
    expect(html).toContain(
      'aria-label="Elo over the last 2 rated duels, from 1,000 to 1,012, high 1,020. Savant starts at 1,100"',
    );
    expect(html).toContain('<p>High <span class="text-text">1,020</span></p>');
    expect(html).toContain('stroke="#16161a"');
    expect(renderChart({ points: points.slice(0, 2), next: null })).toContain("Elo · last 1 rated duel<");
  });

  test("title, unit, count and aria can be replaced", () => {
    const html = renderChart({ ...sprint, points, count: 3 });
    expect(html).toContain("Score · last 3 verified runs");
    expect(html).toContain('aria-label="Score trend for tests"');
    expect(html).not.toMatch(/Elo|duel/);
  });

  test("empty text can be replaced", () => {
    const html = renderChart({ ...sprint, points: points.slice(0, 1), count: 1 });
    expect(html).toContain("No line yet.");
    expect(html).toContain(">Score</h2>");
    expect(html).not.toMatch(/Elo|duel/);
  });
});

describe("screen", () => {
  test("/sprint/history is for players and /sprint links to it", () => {
    const page = source("app/sprint/history/page.tsx");
    expect(page).toMatch(/requirePlayer\(["']\/sprint\/history["']\)/);
    for (const part of ["SprintHistory", "SiteHeaderView", "SiteFooter"]) expect(page).toContain(`<${part}`);
    expect(source("app/sprint/page.tsx")).toMatch(/href=[{]?["']\/sprint\/history["']/);
  });

  test("the screen has its data, chart, paging, empty and error states, on tokens only", () => {
    const screen = source("components/SprintHistory.tsx");
    for (const part of [
      "@/lib/sprint-client",
      "@/lib/sprint-history",
      "<EloChart",
      "friendlyError",
      'role="alert"',
      "Try again",
      "<button",
      "Previous",
      "Next",
    ]) {
      expect(screen, part).toContain(part);
    }
    expect(screen).toMatch(/href=[{]?["']\/sprint["']/);
    expect(screen).not.toMatch(/gradient/);
    expect(screen).not.toMatch(/#[0-9a-fA-F]{6}\b/);
  });
});
