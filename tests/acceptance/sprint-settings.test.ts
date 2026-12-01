import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterEach, describe, expect, test, vi } from "vitest";
import { DEFAULT_SPRINT_SETTINGS, type SprintOp, type SprintSettings } from "@/lib/sprint";

// Definition of done for the Sprint settings in the play lobby.

type Draft = {
  durationSec: string;
  ops: Record<SprintOp, { on: boolean; aMin: string; aMax: string; bMin: string; bMax: string }>;
};
type Prefs = {
  SPRINT_SETTINGS_KEY: string;
  SPRINT_PACE_KEY: string;
  parsePreset: (v: unknown) => string;
  parseCustomSettings: (raw: string | null) => SprintSettings | null;
  parsePaceChoice: (raw: string | null) => string;
  readCustomSettings: () => SprintSettings | null;
  saveCustomSettings: (s: SprintSettings) => void;
  readPaceChoice: () => string;
  savePaceChoice: (c: string) => void;
  paceAgainst: (preset: string, choice: string) => string | null;
  resolveSprintRun: (preset: string, custom: SprintSettings | null, choice: string) => Record<string, unknown>;
  toDraft: (s: SprintSettings) => Draft;
  parseDraft: (d: Draft) => { settings?: SprintSettings; error?: string };
};

const SRC = fileURLToPath(new URL("../../src", import.meta.url));

function need(p: string): string {
  const file = join(SRC, p);
  expect(existsSync(file), `src/${p} should exist`).toBe(true);
  return file;
}

async function lib(): Promise<Prefs> {
  const file = need("lib/sprint-prefs.ts");
  return (await import(/* @vite-ignore */ file)) as Prefs;
}

const custom: SprintSettings = { durationSec: 45, ops: { mul: { aMin: 3, aMax: 9, bMin: 4, bMax: 20 } } };

function stubStorage(storage: unknown) {
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("window", { localStorage: storage, addEventListener: () => {}, removeEventListener: () => {} });
}
function memoryStorage() {
  const data = new Map<string, string>();
  stubStorage({
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, String(v)),
    removeItem: (k: string) => void data.delete(k),
  });
  return data;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("preferences", () => {
  test("preset and pace fall back when invalid or missing", async () => {
    const p = await lib();
    expect(p.parsePreset("custom")).toBe("custom");
    expect(p.parsePreset("zetamac")).toBe("zetamac");
    for (const bad of [undefined, "", "Custom", ["custom", "custom"], "__proto__"]) expect(p.parsePreset(bad)).toBe("zetamac");
    for (const ok of ["pb", "avg10", "off"]) expect(p.parsePaceChoice(ok)).toBe(ok);
    for (const bad of [null, "", "best"]) expect(p.parsePaceChoice(bad)).toBe("pb");
  });

  test("stored settings are validated again", async () => {
    const { parseCustomSettings } = await lib();
    expect(parseCustomSettings(JSON.stringify({ ...custom, extra: 1 }))).toEqual(custom);
    for (const bad of [null, "", "{", "null", "[]", JSON.stringify({ ...custom, durationSec: 5 })]) {
      expect(parseCustomSettings(bad)).toBeNull();
    }
  });

  test("settings and pace are remembered, bad stored values are ignored", async () => {
    const data = memoryStorage();
    const p = await lib();
    expect(p.readCustomSettings()).toBeNull();
    expect(p.readPaceChoice()).toBe("pb");
    p.saveCustomSettings(custom);
    p.savePaceChoice("avg10");
    expect(p.readCustomSettings()).toEqual(custom);
    expect(p.readPaceChoice()).toBe("avg10");
    expect(data.size).toBe(2);
    data.set(p.SPRINT_SETTINGS_KEY, "{");
    data.set(p.SPRINT_PACE_KEY, "fast");
    expect(p.readCustomSettings()).toBeNull();
    expect(p.readPaceChoice()).toBe("pb");
  });

  test("blocked storage never throws", async () => {
    const p = await lib();
    const blocked = () => {
      throw new Error("blocked");
    };
    stubStorage({ getItem: blocked, setItem: blocked, removeItem: blocked });
    expect(() => p.readCustomSettings()).not.toThrow();
    expect(() => p.readPaceChoice()).not.toThrow();
    expect(() => p.saveCustomSettings(custom)).not.toThrow();
    expect(() => p.savePaceChoice("off")).not.toThrow();
  });

  test("PB pace is for the zetamac preset only", async () => {
    const { paceAgainst } = await lib();
    expect(paceAgainst("zetamac", "pb")).toBe("pb");
    expect(paceAgainst("zetamac", "avg10")).toBe("avg10");
    expect(paceAgainst("zetamac", "off")).toBeNull();
    expect(paceAgainst("custom", "pb")).toBeNull();
    expect(paceAgainst("custom", "avg10")).toBe("avg10");
    expect(paceAgainst("custom", "off")).toBeNull();
  });

  test("the run to start", async () => {
    const { resolveSprintRun } = await lib();
    expect(resolveSprintRun("custom", custom, "avg10")).toEqual({ preset: "custom", settings: custom, against: "avg10" });
    expect(resolveSprintRun("zetamac", custom, "pb")).toEqual({ preset: "zetamac", against: "pb" });
    expect(resolveSprintRun("custom", null, "pb")).toEqual({ preset: "zetamac", against: "pb" });
  });
});

describe("the custom form", () => {
  test("settings go to the form and back", async () => {
    const { toDraft, parseDraft } = await lib();
    for (const s of [custom, DEFAULT_SPRINT_SETTINGS]) expect(parseDraft(toDraft(s)).settings).toEqual(s);
    expect(toDraft(custom).ops.add.on).toBe(false);
  });

  test("mistakes get a plain sentence", async () => {
    const { toDraft, parseDraft } = await lib();
    const range = { on: true, aMin: "2", aMax: "9", bMin: "2", bMax: "9" };
    const withOp = (op: SprintOp, r: Partial<typeof range>): Draft => {
      const d = toDraft(custom);
      return { ...d, ops: { ...d.ops, [op]: { ...range, ...r } } };
    };
    const off = toDraft(custom);
    const bad: Draft[] = [
      { ...toDraft(custom), durationSec: "29" },
      { ...toDraft(custom), durationSec: "601" },
      { ...toDraft(custom), durationSec: "" },
      { ...off, ops: { ...off.ops, mul: { ...off.ops.mul, on: false } } },
      withOp("mul", { aMin: "" }), // blank is not 0
      withOp("add", { bMax: "1.5" }),
      withOp("mul", { aMin: "10" }),
      withOp("div", { aMin: "0" }),
      withOp("sub", { bMin: "0" }),
    ];
    for (const d of bad) {
      const { error, settings } = parseDraft(d);
      expect(settings).toBeUndefined();
      expect(typeof error).toBe("string");
      expect(error).not.toBe("");
      expect(error).not.toMatch(/Sprint settings|durationSec|[ab]M(in|ax)|\b(div|sub|mul)\b/);
    }
    expect(parseDraft(bad[0]).error).toMatch(/30.*600/);
  });
});

/** Loads a TSX module: the tsconfig keeps JSX as is, so it is compiled here. */
const req = createRequire(import.meta.url);
const cache = new Map<string, Record<string, unknown>>();
const stubs: Record<string, unknown> = {
  "next/link": {
    __esModule: true,
    default: ({ href, children, className }: { href: string; children: unknown; className?: string }) =>
      req("react").createElement("a", { href, className }, children),
  },
  "next/navigation": { __esModule: true, useRouter: () => ({ push() {}, replace() {}, prefetch() {} }) },
};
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
    if (Object.hasOwn(stubs, id)) return stubs[id];
    const base = id.startsWith("@/") ? join(SRC, id.slice(2)) : id.startsWith(".") ? join(dirname(file), id) : null;
    if (base === null) return req(id);
    const found = [base, `${base}.ts`, `${base}.tsx`].find((f) => existsSync(f) && statSync(f).isFile());
    if (!found) throw new Error(`can't resolve ${id}`);
    return loadTsx(found);
  };
  new Function("require", "module", "exports", js)(localRequire, mod, mod.exports);
  return mod.exports;
}

describe("screens", () => {
  test("the card offers the standard run, custom settings and pace", () => {
    const file = need("components/SprintLobby.tsx");
    const { createElement } = req("react");
    const { renderToStaticMarkup } = req("react-dom/server");
    const html: string = renderToStaticMarkup(createElement(loadTsx(file).default));
    const text = html
      .replace(/<[^>]*>/g, " ")
      .replace(/&#x27;/g, "'")
      .replace(/\s+/g, " ");
    for (const part of ["Sprint", "Standard 120s", "Custom runs don't count toward PBs.", "PB", "Last 10", "Off"]) {
      expect(text, part).toContain(part);
    }
    expect(html).toMatch(/href="\/sprint\?preset=zetamac/);
    expect(html.match(/type="radio"/g)).toHaveLength(3);
    expect(html.match(/type="checkbox"/g)).toHaveLength(4);
    const source = readFileSync(file, "utf8");
    expect(source).toContain('role="alert"');
    expect(source).toContain("/sprint?preset=custom");
    expect(source).not.toMatch(/gradient|confetti|shadow-|blur-|#[0-9a-fA-F]{6}\b/);
  });

  test("/play shows it below the duel card", () => {
    const page = readFileSync(need("app/play/page.tsx"), "utf8");
    expect(page).toContain("<SprintLobby");
    expect(page.indexOf("<SprintLobby")).toBeGreaterThan(page.indexOf("<Lobby />"));
  });

  test("/sprint reads the preset and the room uses it", () => {
    const page = readFileSync(need("app/sprint/page.tsx"), "utf8");
    expect(page).toContain("searchParams");
    expect(page).toContain("parsePreset(");
    const room = readFileSync(need("components/SprintRoom.tsx"), "utf8");
    expect(room).toContain("resolveSprintRun(");
    expect(room).toContain("vs last 10");
    expect(room).not.toMatch(/const PRESET\b/);
  });
});
