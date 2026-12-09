import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, test } from "vitest";

// Definition of done: header and footer restyled per the shared UI audit, every route kept.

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
  "@/lib/supabase/server": () => ({
    __esModule: true,
    createClient: async () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
  }),
  "@/components/EarlyAccess": () => ({
    __esModule: true,
    ENTER_CODE_ANCHOR: "early-access",
    ENTER_CODE_EVENT: "erudent:enter-code",
  }),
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

function renderHeader(props: Record<string, unknown>): string {
  const view = loadTsx(need("components/SiteHeader.tsx")).SiteHeaderView;
  expect(typeof view, "SiteHeader exports SiteHeaderView").toBe("function");
  const { createElement } = req("react");
  const { renderToStaticMarkup } = req("react-dom/server");
  return renderToStaticMarkup(createElement(view, props));
}

function renderFooter(): string {
  const footer = loadTsx(need("components/SiteFooter.tsx")).default;
  expect(typeof footer, "SiteFooter default export").toBe("function");
  const { createElement } = req("react");
  const { renderToStaticMarkup } = req("react-dom/server");
  return renderToStaticMarkup(createElement(footer));
}

const classesOf = (cls: string | undefined) => (cls ?? "").split(/\s+/).filter(Boolean);

function tagClass(html: string, tag: string): string[] {
  const m = html.match(new RegExp(`<${tag}\\b[^>]*class="([^"]*)"`));
  expect(m, `<${tag}> with a class`).not.toBeNull();
  return classesOf(m?.[1]);
}

function anchors(html: string): string[] {
  return html.match(/<a\b[^>]*>/g) ?? [];
}
function hrefs(html: string): string[] {
  return anchors(html).map((a) => a.match(/href="([^"]*)"/)?.[1] ?? "");
}
function linkClass(html: string, href: string): string[] {
  const a = anchors(html).find((t) => t.includes(`href="${href}"`));
  expect(a, `link to ${href}`).toBeDefined();
  return classesOf(a?.match(/class="([^"]*)"/)?.[1]);
}
const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");

describe("SiteHeader restyle", () => {
  test("header has a hairline rule beneath it", () => {
    const cls = tagClass(renderHeader({ state: "signed-out" }), "header");
    expect(cls).toContain("border-b");
    expect(cls).toContain("border-hairline");
  });

  test("header uses the space-4 / space-16 gutter, not the old clamp", () => {
    const html = renderHeader({ state: "player" });
    const cls = tagClass(html, "header");
    expect(cls).toContain("px-(--space-4)");
    expect(cls).toContain("md:px-(--space-16)");
    expect(html).not.toContain("clamp(20px,4vw,56px)");
  });

  test("text links come from ui.ts quiet: 44px target and a focus-visible outline", () => {
    const html = renderHeader({ state: "player" });
    for (const href of ["/rules", "/rankings", "/settings"]) {
      const cls = linkClass(html, href);
      expect(cls, href).toContain("min-h-11");
      expect(cls, href).toContain("focus-visible:outline-2");
    }
  });

  test("the action button is the secondary style at 44px, bold, with a focus-visible outline", () => {
    for (const [state, href] of [
      ["signed-out", "/login?next=/play"],
      ["player", "/play"],
    ] as const) {
      const cls = linkClass(renderHeader({ state }), href);
      expect(cls, href).toContain("h-11");
      expect(cls, href).toContain("border");
      expect(cls, href).toContain("font-bold");
      expect(cls, href).toContain("text-[15px]");
      expect(cls, href).toContain("focus-visible:outline-2");
    }
  });

  test("Sign out keeps a 44px target and gains a focus-visible outline", () => {
    const html = renderHeader({ state: "no-access" });
    const m = html.match(/<button\b[^>]*class="([^"]*)"[^>]*>\s*Sign out/);
    expect(m, "Sign out button").not.toBeNull();
    const cls = classesOf(m?.[1]);
    expect(cls).toContain("min-h-11");
    expect(cls).toContain("focus-visible:outline-2");
  });

  test("every route and link is kept for each state", () => {
    const out = renderHeader({ state: "signed-out" });
    expect(hrefs(out)).toEqual(expect.arrayContaining(["/", "/rules", "/rankings", "/login?next=/play"]));
    expect(hrefs(out)).not.toContain("/settings");

    const player = renderHeader({ state: "player" });
    expect(hrefs(player)).toEqual(expect.arrayContaining(["/", "/rules", "/rankings", "/settings", "/play"]));
    expect(text(player)).toContain("Settings");

    const noAccess = renderHeader({ state: "no-access" });
    expect(text(noAccess)).toContain("Enter code");
    expect(noAccess).toContain('action="/auth/signout"');

    const setup = renderHeader({ state: "setup" });
    expect(setup).toContain('action="/auth/signout"');
    expect(hrefs(setup)).not.toContain("/play");
    expect(hrefs(setup)).not.toContain("/login?next=/play");
  });

  test("current page highlighting, nav label and the 320px wordmark rule are kept", () => {
    const rankings = renderHeader({ state: "player", current: "rankings" });
    const rk = anchors(rankings).find((a) => a.includes('href="/rankings"'));
    expect(rk).toContain('aria-current="page"');

    const play = renderHeader({ state: "player", current: "play" });
    const pl = anchors(play).find((a) => a.includes('href="/play"'));
    expect(pl).toContain('aria-current="page"');

    expect(rankings).toContain('aria-label="Site"');
    expect(rankings).toMatch(/max-\[359px\]:sr-only[^>]*>Erudent</);
  });
});

describe("SiteFooter restyle", () => {
  test("footer uses the same space-4 / space-16 gutter and keeps the hairline", () => {
    const html = renderFooter();
    const cls = tagClass(html, "footer");
    expect(cls).toContain("px-(--space-4)");
    expect(cls).toContain("md:px-(--space-16)");
    expect(cls).toContain("border-t");
    expect(cls).toContain("border-hairline");
    expect(html).not.toContain("clamp(20px,4vw,56px)");
  });

  test("footer keeps the 13px muted caption and the Instagram link", () => {
    const html = renderFooter();
    expect(html).toContain("text-[13px]");
    expect(html).toContain("text-ink-muted");
    expect(text(html)).toContain("Built by Omerta");
    const ig = anchors(html).find((a) => a.includes('href="https://www.instagram.com/omertabuilds/"'));
    expect(ig).toBeDefined();
    expect(ig).toContain('target="_blank"');
    expect(ig).toContain("noopener");
    expect(ig).toContain("min-h-11");
  });
});
