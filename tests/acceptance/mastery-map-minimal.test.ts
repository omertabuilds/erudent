import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, test } from "vitest";
import * as mastery from "@/lib/mastery";

// Definition of done: MasteryMap is a calm topic list (name, score, one bar), details on select/hover only.

const SRC = fileURLToPath(new URL("../../src", import.meta.url));
const req = createRequire(import.meta.url);
const FILE = join(SRC, "components/MasteryMap.tsx");

const cache = new Map<string, Record<string, unknown>>();
function loadTsx(file: string): Record<string, unknown> {
  const hit = cache.get(file);
  if (hit) return hit;
  const mod = { exports: {} as Record<string, unknown> };
  cache.set(file, mod.exports);
  const js = ts.transpileModule(readFileSync(file, "utf8"), {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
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

type Row = { topic: string; tier: number; attempted: number; correct: number };

function render(rows: Row[]): string {
  expect(existsSync(FILE), "src/components/MasteryMap.tsx exists").toBe(true);
  const comp = loadTsx(FILE).default;
  expect(typeof comp, "MasteryMap default export").toBe("function");
  const { createElement } = req("react");
  const { renderToStaticMarkup } = req("react-dom/server");
  return renderToStaticMarkup(createElement(comp, { rows }));
}

const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/&#x27;|’/g, "'").replace(/\s+/g, " ");

// Geometry: tier 2, 30/40 -> score 75, clears Apprentice, most answers -> default topic.
// Algebra: tier 1, 3/4 -> score 4.
const ROWS: Row[] = [
  { topic: "Geometry", tier: 2, attempted: 40, correct: 30 },
  { topic: "Algebra", tier: 1, attempted: 4, correct: 3 },
];

/** One chunk per row: everything from a row's aria-expanded attribute up to the next row's. */
function rowChunks(html: string): string[] {
  return html.split(/aria-expanded="/).slice(1);
}

describe("MasteryMap as a minimal topic list", () => {
  test("no SVG, gradients, glows, mono face, raw colours or emoji", () => {
    const html = render(ROWS);
    expect(html).not.toMatch(/<svg\b/);
    expect(html).not.toMatch(/gradient/i);
    expect(html).not.toContain("font-mono");
    expect(html).not.toContain("overflow-x-auto");
    expect(html).not.toContain("min-w-[720px]");
    const src = readFileSync(FILE, "utf8");
    expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(src).not.toMatch(/rgba?\(/);
    expect(src).not.toMatch(/gradient|backdrop-blur|shadow-|drop-shadow/i);
    expect(src).not.toMatch(/<svg\b/);
    expect(src).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(src).not.toContain("layoutMap");
  });

  test("one row per topic, in TOPICS order, each an expandable button", () => {
    const html = render(ROWS);
    const chunks = rowChunks(html);
    expect(chunks).toHaveLength(mastery.TOPICS.length);
    mastery.TOPICS.forEach((name, i) => {
      expect(text(chunks[i].replace(/&amp;/g, "&")), `row ${i}`).toContain(name);
    });
    const buttons = (html.match(/<button\b[^>]*>/g) ?? []).filter((b) => b.includes("aria-expanded"));
    expect(buttons).toHaveLength(mastery.TOPICS.length);
    for (const b of buttons) {
      expect(b).toContain("min-h-11");
      expect(b).toMatch(/focus-visible:/);
    }
  });

  test("only the topic with the most answers starts expanded", () => {
    const chunks = rowChunks(render(ROWS));
    const open = chunks.map((c, i) => (c.startsWith("true") ? i : -1)).filter((i) => i >= 0);
    expect(open).toEqual([mastery.TOPICS.indexOf("Geometry")]);
  });

  test("each row has one bar filled to its score", () => {
    const chunks = rowChunks(render(ROWS));
    const geo = chunks[mastery.TOPICS.indexOf("Geometry")];
    expect(geo).toMatch(/width:\s*75%/);
    expect(text(geo)).toContain("75");
    const alg = chunks[mastery.TOPICS.indexOf("Algebra")];
    expect(alg).toMatch(/width:\s*4%/);
    const untried = chunks[mastery.TOPICS.indexOf("Calculus")];
    expect(untried).toMatch(/width:\s*0%/);
  });

  test("the expanded row shows tier counts and its Clears line", () => {
    const geo = text(rowChunks(render(ROWS))[mastery.TOPICS.indexOf("Geometry")]);
    expect(geo).toContain("APP 30/40");
    expect(geo).toMatch(/NOV —/);
    expect(geo).toMatch(/clears/i);
    expect(geo).toMatch(/apprentice/i);
  });

  test("heading shows overall mastery and total answers; two columns from md", () => {
    const html = render(ROWS);
    expect(html).toContain('id="mastery-title"');
    const heading = text(html.match(/<h2\b[^>]*>[\s\S]*?<\/h2>/)?.[0] ?? "");
    expect(heading).toMatch(/mastery/i);
    expect(heading).toContain("44");
    expect(heading).not.toContain("Geometry");
    expect(html).toContain("md:grid-cols-2");
  });

  test("empty state keeps every row at 0% and shows one quiet line", () => {
    const html = render([]);
    const chunks = rowChunks(html);
    expect(chunks).toHaveLength(mastery.TOPICS.length);
    for (const c of chunks) expect(c).toMatch(/width:\s*0%/);
    expect(text(html)).toContain("Answer questions to light this up.");
  });

  test("mastery data helpers are left in place", () => {
    expect(typeof mastery.layoutMap).toBe("function");
    expect(typeof mastery.topicStats).toBe("function");
    expect(mastery.VIEW_W).toBe(1200);
  });
});
