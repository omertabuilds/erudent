import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

// Definition of done for one radius scale, the Archivo type scale, tabular figures and Archivo loading.

const read = (p: string) =>
  readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8").replace(/\r\n/g, "\n");

const tokens = read("../../src/app/tokens.css");
const globals = read("../../src/app/globals.css");
const layout = read("../../src/app/layout.tsx");
const questionCanvas = read("../../src/components/QuestionCanvas.tsx");
const matchRoom = read("../../src/components/MatchRoom.tsx");
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");
const tokensCode = stripComments(tokens);
const globalsCode = stripComments(globals);

function decl(css: string, name: string): string | null {
  const re = new RegExp(`(?:^|[\\s;{])${name.replace(/[-]/g, "\\-")}\\s*:\\s*([^;]+);`, "m");
  const m = re.exec(css);
  return m ? m[1].trim().replace(/\s+/g, " ") : null;
}

const themeInline = (() => {
  const i = globalsCode.indexOf("@theme inline");
  if (i === -1) return "";
  const open = globalsCode.indexOf("{", i);
  let depth = 0;
  for (let j = open; j < globalsCode.length; j++) {
    if (globalsCode[j] === "{") depth++;
    if (globalsCode[j] === "}" && --depth === 0) return globalsCode.slice(open, j + 1);
  }
  return "";
})();

describe("radius scale", () => {
  test("sm 10px, md 16px, pill and full", () => {
    expect(decl(tokensCode, "--radius-sm")).toBe("10px");
    expect(decl(tokensCode, "--radius-md")).toBe("16px");
    expect(decl(tokensCode, "--radius-pill")).toBe("999px");
    expect(decl(tokensCode, "--radius-full")).toBe("9999px");
  });

  test("old names are aliases onto the scale", () => {
    expect(decl(tokensCode, "--r-sm")).toBe("var(--radius-sm)");
    expect(decl(tokensCode, "--r-md")).toBe("var(--radius-md)");
    expect(decl(tokensCode, "--r-pill")).toBe("var(--radius-pill)");
    const scale = /^var\(--radius-(sm|md|pill|full)\)$/;
    expect(decl(tokensCode, "--radius-lg")).toMatch(scale);
    expect(decl(tokensCode, "--radius-xl")).toMatch(scale);
  });

  test("Tailwind's built-in radius scale is not overridden in @theme", () => {
    expect(themeInline).not.toMatch(/--radius-(xs|sm|md|lg|xl|2xl|3xl|4xl)\s*:/);
  });
});

describe("Archivo type scale", () => {
  const sizes: Record<string, string> = {
    hero: "clamp(52px, 8vw, 104px)",
    section: "clamp(36px, 5vw, 56px)",
    card: "28px",
    lede: "19px",
    body: "17px",
    label: "15px",
    caption: "13px",
  };

  test("size tokens match DESIGN-SYSTEM.md", () => {
    for (const [name, value] of Object.entries(sizes)) {
      expect(decl(tokensCode, `--type-${name}`), name).toBe(value);
    }
  });

  test("line-height and tracking tokens", () => {
    expect(decl(tokensCode, "--type-hero-leading")).toBe("0.95");
    expect(decl(tokensCode, "--type-hero-tracking")).toBe("-0.04em");
    expect(decl(tokensCode, "--type-section-leading")).toBe("1");
    expect(decl(tokensCode, "--type-section-tracking")).toBe("-0.03em");
    expect(decl(tokensCode, "--type-card-tracking")).toBe("-0.02em");
    expect(decl(tokensCode, "--type-lede-leading")).toBe("29px");
    expect(decl(tokensCode, "--type-body-leading")).toBe("26px");
    for (const name of Object.keys(sizes)) {
      expect(decl(tokensCode, `--type-${name}-leading`), name).not.toBeNull();
      expect(decl(tokensCode, `--type-${name}-tracking`), name).not.toBeNull();
    }
  });

  test("exposed to Tailwind as text-* sizes in @theme inline", () => {
    for (const name of Object.keys(sizes)) {
      expect(decl(themeInline, `--text-${name}`), name).toBe(`var(--type-${name})`);
      expect(decl(themeInline, `--text-${name}--line-height`), name).toBe(`var(--type-${name}-leading)`);
      expect(decl(themeInline, `--text-${name}--letter-spacing`), name).toBe(`var(--type-${name}-tracking)`);
    }
    expect(themeInline).not.toMatch(/--text-(xs|sm|base|lg|xl|\dxl)\s*:/);
  });

  test("base heading styles sit in @layer base so utilities still win", () => {
    const outsideLayers = globalsCode.replace(/@layer\s+base\s*\{[\s\S]*?\n\}/g, "");
    expect(globalsCode).toMatch(/@layer\s+base\s*\{[\s\S]*\bh1\b[\s\S]*var\(--type-hero\)/);
    expect(outsideLayers).not.toMatch(/(^|[\s,}])h[123]\s*[,{]/m);
  });
});

describe("font and figures", () => {
  test("Archivo is the sans face, with a var() fallback", () => {
    const sans = decl(tokensCode, "--font-sans") ?? "";
    expect(sans).toMatch(/^var\(\s*--font-archivo\s*,\s*"?Archivo"?\s*\)/);
    expect(sans).toMatch(/sans-serif$/);
  });

  test("no Geist and no mono face left in the CSS", () => {
    expect(tokens).not.toMatch(/geist/i);
    expect(globals).not.toMatch(/geist/i);
    expect(decl(themeInline, "--font-mono")).toBe("var(--font-sans)");
  });

  test("no leftover TODO about loading the font", () => {
    expect(tokens).not.toMatch(/TODO/);
    expect(globals).not.toMatch(/TODO/);
  });

  test("tabular figures on body", () => {
    const body = /(^|\s)body\s*\{([^}]*)\}/m.exec(globalsCode)?.[2] ?? "";
    expect(body).toMatch(/font-variant-numeric\s*:\s*tabular-nums/);
  });

  test("every var() is defined in the two files or has a fallback", () => {
    const all = tokensCode + "\n" + globalsCode;
    const undefinedRefs: string[] = [];
    for (const m of all.matchAll(/var\(\s*(--[\w-]+)\s*(,)?/g)) {
      if (m[2]) continue;
      const name = m[1];
      const defined = new RegExp(`(^|[\\s;{])${name}\\s*:`, "m").test(all);
      if (!defined) undefinedRefs.push(name);
    }
    expect(undefinedRefs).toEqual([]);
  });

  test("no overflow masking", () => {
    expect(globalsCode).not.toMatch(/overflow(-x)?\s*:\s*(hidden|clip)/);
    expect(tokensCode).not.toMatch(/overflow(-x)?\s*:\s*(hidden|clip)/);
  });
});

describe("Archivo is loaded in layout.tsx", () => {
  test("imports localFont from next/font/local", () => {
    expect(layout).toMatch(/import\s+localFont\s+from\s*["']next\/font\/local["']/);
    expect(layout).not.toMatch(/next\/font\/google/);
  });

  test("sets variable --font-archivo with weights 400, 600, 700 and 800", () => {
    const start = layout.indexOf("localFont(");
    const end = start === -1 ? -1 : layout.indexOf("\n});", start);
    const call = start === -1 || end === -1 ? "" : layout.slice(start, end + 4);
    expect(call).toMatch(/variable\s*:\s*["']--font-archivo["']/);
    for (const w of ["400", "600", "700", "800"]) {
      expect(call, w).toMatch(new RegExp(`["']${w}["']`));
    }
  });

  test("puts the Archivo variable class on <html> or <body>", () => {
    const name = /const\s+(\w+)\s*=\s*localFont\(/.exec(layout)?.[1] ?? "__none__";
    expect(layout).toMatch(new RegExp(`<(html|body)[^>]*className=\\{[^}]*\\b${name}\\.variable\\b`));
  });

  test("no longer references Geist", () => {
    expect(layout).not.toMatch(/geist/i);
  });

  test("keeps the theme script and dark default", () => {
    expect(layout).toMatch(/data-theme="dark"/);
    expect(layout).toMatch(/erudent-theme/);
  });

  test("component comments no longer mention Geist Mono", () => {
    expect(questionCanvas).not.toMatch(/geist/i);
    expect(matchRoom).not.toMatch(/geist/i);
  });
});
