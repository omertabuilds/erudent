import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, test } from "vitest";

// Definition of done: StatusPage, AuthShell and Avatar use the audit's tokens; behaviour unchanged.

const SRC = fileURLToPath(new URL("../../src", import.meta.url));
const req = createRequire(import.meta.url);

function need(p: string): string {
  const file = join(SRC, p);
  expect(existsSync(file), `src/${p} should exist`).toBe(true);
  return file;
}

const STUBS: Record<string, () => unknown> = {
  "next/link": () => {
    const { createElement } = req("react");
    return {
      __esModule: true,
      default: ({ href, children, ...rest }: Record<string, unknown>) => createElement("a", { href, ...rest }, children),
    };
  },
  "next/image": () => {
    const { createElement } = req("react");
    return {
      __esModule: true,
      default: ({ src, alt, width, height, className }: Record<string, unknown>) =>
        createElement("img", { src, alt, width, height, className }),
    };
  },
};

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
    if (STUBS[id]) return STUBS[id]();
    const base = id.startsWith("@/") ? join(SRC, id.slice(2)) : id.startsWith(".") ? join(dirname(file), id) : null;
    if (base === null) return req(id);
    const found = [base, `${base}.ts`, `${base}.tsx`].find((f) => existsSync(f) && statSync(f).isFile());
    if (!found) throw new Error(`can't resolve ${id}`);
    return loadTsx(found);
  };
  new Function("require", "module", "exports", js)(localRequire, mod, mod.exports);
  return mod.exports;
}

function render(file: string, exportName: string, props: Record<string, unknown>, ...children: unknown[]): string {
  const comp = loadTsx(need(file))[exportName];
  expect(typeof comp, `${file} exports ${exportName}`).toBe("function");
  const { createElement } = req("react");
  const { renderToStaticMarkup } = req("react-dom/server");
  return renderToStaticMarkup(createElement(comp, props, ...children));
}

const classesOf = (cls: string | undefined) => (cls ?? "").split(/\s+/).filter(Boolean);

/** Class list of the element whose direct text content is `inner`. */
function classBefore(html: string, inner: string): string[] {
  const esc = inner.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = html.match(new RegExp(`<\\w+\\b[^>]*class="([^"]*)"[^>]*>\\s*${esc}\\s*<`));
  expect(m, `element containing ${inner}`).not.toBeNull();
  return classesOf(m?.[1]);
}

describe("StatusPage", () => {
  const html = () => render("components/StatusPage.tsx", "default", { line: "This page does not exist.", code: "404" });

  test("button uses ink fill, on-ink text, the r-md radius and bold weight", () => {
    const cls = classBefore(html(), "Back to Play");
    expect(cls).toContain("bg-ink");
    expect(cls).toContain("text-on-ink");
    expect(cls).toContain("rounded-(--r-md)");
    expect(cls).toContain("font-bold");
    expect(cls).not.toContain("bg-text");
    expect(cls).not.toContain("rounded-(--radius-md)");
  });

  test("status code is the 13px kicker with tabular figures, not mono", () => {
    const cls = classBefore(html(), "404");
    expect(cls).not.toContain("font-mono");
    expect(cls).toContain("tabular-nums");
    expect(cls).toContain("text-[13px]");
    expect(cls).toContain("font-semibold");
    expect(cls).toContain("tracking-[0.08em]");
    expect(cls).toContain("uppercase");
    expect(cls).toContain("text-ink-muted");
  });

  test("heading uses ink text; link, label and no-code variant unchanged", () => {
    const out = html();
    expect(out).toMatch(/<h1\b[^>]*class="[^"]*\btext-ink\b[^"]*"[^>]*>This page does not exist\.<\/h1>/);
    expect(out).toContain('href="/play"');
    const noCode = render("components/StatusPage.tsx", "default", { line: "Something broke." });
    expect(noCode).not.toContain("404");
    expect(noCode).toContain("Something broke.");
  });
});

describe("AuthShell", () => {
  test("panel uses tokens: r-md radius, hairline border, surface fill, no blur or raw colours", () => {
    const out = render("components/AuthShell.tsx", "default", { aside: "ASIDE" }, "PANEL");
    const cls = classBefore(out, "PANEL");
    expect(cls).toContain("rounded-(--r-md)");
    expect(cls).not.toContain("rounded-(--radius-md)");
    expect(cls).toContain("border");
    expect(cls.some((c) => c === "border-hairline" || c === "border-rule")).toBe(true);
    expect(cls.some((c) => c.startsWith("backdrop-blur"))).toBe(false);
    expect(cls.join(" ")).not.toMatch(/#[0-9a-fA-F]{3,8}|rgba\(/);
    expect(out).not.toContain("#2c2c33");
  });

  test("shell keeps the dark theme, photo, home link and aside", () => {
    const out = render("components/AuthShell.tsx", "default", { aside: "ASIDE" }, "PANEL");
    expect(out).toContain('data-theme="dark"');
    expect(out).toContain("/images/mountain-hero.jpg");
    expect(out).toContain('href="/"');
    expect(out).toContain("ASIDE");
  });

  test("step segments use tokens, not raw hex", () => {
    const out = render("components/AuthShell.tsx", "Steps", { total: 3, done: 1, label: "Setup progress" });
    expect(out).toContain('role="progressbar"');
    expect(out).toContain('aria-valuenow="1"');
    const spans = [...out.matchAll(/<span\b[^>]*class="([^"]*)"/g)].map((m) => classesOf(m[1]));
    expect(spans).toHaveLength(3);
    for (const cls of spans) {
      expect(cls.join(" ")).not.toMatch(/#[0-9a-fA-F]{3,8}/);
      expect(cls.some((c) => c.startsWith("bg-["))).toBe(false);
    }
    expect(spans[1].some((c) => c === "bg-hairline" || c === "bg-rule")).toBe(true);
    expect(spans[0].join(" ")).not.toBe(spans[1].join(" "));
  });

  test("SignOutButton still posts to /auth/signout", () => {
    const out = render("components/AuthShell.tsx", "SignOutButton", {});
    expect(out).toContain('action="/auth/signout"');
    expect(out).toContain('method="post"');
    expect(out).toMatch(/<button\b[^>]*type="submit"[^>]*>Sign out<\/button>/);
  });
});

describe("Avatar", () => {
  test("uses the radius-full token and keeps the initial and size", () => {
    const out = render("components/Avatar.tsx", "default", { username: "alice", size: 40 });
    const m = out.match(/<span\b[^>]*class="([^"]*)"/);
    const cls = classesOf(m?.[1]);
    expect(cls).toContain("rounded-(--radius-full)");
    expect(cls).not.toContain("rounded-full");
    expect(out).toContain(">A</span>");
    expect(out).toMatch(/width:\s*40px/);
    expect(out).toContain('aria-hidden="true"');
  });

  test("an empty username still renders", () => {
    const out = render("components/Avatar.tsx", "default", { username: "", size: 24 });
    expect(out).toMatch(/<span\b/);
  });
});

describe("RankBadge", () => {
  test("still renders the badge image with its rank name", () => {
    const out = render("components/RankBadge.tsx", "default", { rank: 3, size: 32, className: "x-test" });
    expect(out).toContain("/images/badges/rank-3-scholar.svg");
    expect(out).toContain('alt="Scholar rank badge"');
    expect(out).toContain("x-test");
    const deco = render("components/RankBadge.tsx", "default", { rank: 1, decorative: true });
    expect(deco).toContain('alt=""');
  });
});
