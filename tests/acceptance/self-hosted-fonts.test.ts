import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

// Definition of done: Archivo is self-hosted with next/font/local, nothing in src/ fetches fonts from Google.

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const srcDir = join(root, "src");
const appDir = join(srcDir, "app");
const layout = readFileSync(join(appDir, "layout.tsx"), "utf8").replace(/\r\n/g, "\n");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|js|jsx|mjs|css|html)$/.test(name)) out.push(p);
  }
  return out;
}

function localFontCall(): string {
  const start = layout.indexOf("localFont(");
  if (start === -1) return "";
  let depth = 0;
  for (let i = start + "localFont".length; i < layout.length; i++) {
    if (layout[i] === "(") depth++;
    if (layout[i] === ")" && --depth === 0) return layout.slice(start, i + 1);
  }
  return "";
}

describe("no Google font fetching in src/", () => {
  test("no file in src/ uses next/font/google or links to Google Fonts", () => {
    const offenders = walk(srcDir).filter((f) =>
      /next\/font\/google|fonts\.googleapis\.com|fonts\.gstatic\.com/.test(readFileSync(f, "utf8")),
    );
    expect(offenders.map((f) => f.slice(root.length + 1))).toEqual([]);
  });
});

describe("Archivo loaded with next/font/local", () => {
  test("layout.tsx imports localFont from next/font/local", () => {
    expect(layout).toMatch(/import\s+\w+\s+from\s*["']next\/font\/local["']/);
  });

  test("same variable and display as before, class on <html>", () => {
    const call = localFontCall();
    expect(call).toMatch(/variable\s*:\s*["']--font-archivo["']/);
    expect(call).toMatch(/display\s*:\s*["']swap["']/);
    const name = /const\s+(\w+)\s*=\s*\w+\(\s*\{[\s\S]*?--font-archivo/.exec(layout)?.[1] ?? "__none__";
    expect(layout).toMatch(new RegExp(`<html[^>]*className=\\{[^}]*\\b${name}\\.variable\\b`));
  });

  test("weights 400, 600, 700 and 800 in normal style, each a woff2", () => {
    const call = localFontCall();
    const entries = [...call.matchAll(/\{[^{}]*path\s*:\s*["']([^"']+)["'][^{}]*\}/g)].map((m) => m[0]);
    const weights = entries.map((e) => /weight\s*:\s*["'](\d+)["']/.exec(e)?.[1]).sort();
    expect(weights).toEqual(["400", "600", "700", "800"]);
    for (const e of entries) {
      expect(e).toMatch(/style\s*:\s*["']normal["']/);
      expect(e).toMatch(/path\s*:\s*["'][^"']+\.woff2["']/);
    }
  });

  test("every font path exists, is a real woff2, and ships with the OFL license", () => {
    const paths = [...localFontCall().matchAll(/path\s*:\s*["']([^"']+)["']/g)].map((m) => m[1]);
    expect(paths.length).toBeGreaterThanOrEqual(4);
    for (const p of paths) {
      const file = resolve(appDir, p);
      expect(existsSync(file), p).toBe(true);
      const head = readFileSync(file).subarray(0, 4).toString("latin1");
      expect(head, p).toBe("wOF2");
      const dir = dirname(file);
      const licensed = [dir, dirname(dir)].some((d) =>
        ["OFL.txt", "LICENSE", "LICENSE.txt", "LICENSE.md"].some((n) => {
          const f = join(d, n);
          return existsSync(f) && /SIL Open Font License/i.test(readFileSync(f, "utf8"));
        }),
      );
      expect(licensed, `OFL license next to ${p}`).toBe(true);
    }
  });
});
