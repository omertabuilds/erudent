import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

// Definition of done for the shared-UI audit doc (docs/ui-audit.md).

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const FILE = `${ROOT}docs/ui-audit.md`;

function load(): string {
  return existsSync(FILE) ? readFileSync(FILE, "utf8").replace(/\r\n/g, "\n") : "";
}

/** Text of a `## <name>` section, up to the next `## ` heading. */
function section(doc: string, name: string): string {
  const re = new RegExp(`^##[ \\t]+${name}\\b.*$`, "im");
  const m = re.exec(doc);
  if (!m) return "";
  const rest = doc.slice(m.index + m[0].length);
  const next = rest.search(/^##[ \t]+\S/m);
  return next === -1 ? rest : rest.slice(0, next);
}

/** `### S<n>.` finding blocks inside the Shared section. */
function findings(shared: string): string[] {
  const parts = shared.split(/^###[ \t]+/m).slice(1);
  return parts.filter((p) => /^S\d+\b/.test(p));
}

function field(block: string, name: string): string {
  const m = new RegExp(`\\*\\*${name}:\\*\\*(.*)$`, "im").exec(block);
  return m ? m[1].trim() : "";
}

describe("docs/ui-audit.md", () => {
  test("exists with Method and Shared sections", () => {
    expect(existsSync(FILE)).toBe(true);
    const doc = load();
    expect(section(doc, "Method").trim().length).toBeGreaterThan(0);
    expect(section(doc, "Shared").trim().length).toBeGreaterThan(0);
  });

  test("method names every checklist item", () => {
    const method = section(load(), "Method").toLowerCase();
    const checks: [string, RegExp][] = [
      ["soft shadows", /shadow/],
      ["icon + title + blurb grids", /icon/],
      ["coloured-dot pills", /dot/],
      ["gradient/glow text", /gradient|glow/],
      ["emoji", /emoji/],
      ["centered-everything", /cent(er|re)/],
      ["mono numbers", /mono/],
      ["filler stats", /filler/],
      ["generic copy", /unlock|supercharge|level up|generic/],
    ];
    for (const [label, re] of checks) {
      expect(method, `Method is missing the ${label} check`).toMatch(re);
    }
    expect(method).toMatch(/high/);
    expect(method).toMatch(/medium/);
    expect(method).toMatch(/low/);
  });

  test("Shared lists the pages it covers as routes", () => {
    const shared = section(load(), "Shared");
    const m = /^###[ \t]+Pages covered.*$/im.exec(shared);
    expect(m, "missing '### Pages covered'").not.toBeNull();
    const after = shared.slice((m?.index ?? 0) + (m?.[0].length ?? 0));
    const end = after.search(/^###[ \t]+/m);
    const body = end === -1 ? after : after.slice(0, end);
    const routes = body.match(/^\s*[-*]\s+`?\/[^\s`]*/gm) ?? [];
    expect(routes.length).toBeGreaterThanOrEqual(3);
  });

  test("Shared has at least 5 well-formed findings", () => {
    const blocks = findings(section(load(), "Shared"));
    expect(blocks.length).toBeGreaterThanOrEqual(5);
    for (const b of blocks) {
      const id = b.split("\n")[0];
      expect(field(b, "Rank").toLowerCase(), `${id}: Rank`).toMatch(/^(high|medium|low)\b/);
      expect(field(b, "Where"), `${id}: Where`).not.toBe("");
      expect(field(b, "Rule"), `${id}: Rule`).not.toBe("");
      expect(field(b, "Fix"), `${id}: Fix`).not.toBe("");
    }
  });

  test("fixes use tokens only, no raw colours", () => {
    const blocks = findings(section(load(), "Shared"));
    expect(blocks.length).toBeGreaterThan(0);
    for (const b of blocks) {
      const fix = field(b, "Fix");
      expect(fix, `raw colour in fix: ${fix}`).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\b(rgb|rgba|hsl|hsla|oklch)\(/);
    }
  });

  test("every cited source path exists", () => {
    const blocks = findings(section(load(), "Shared"));
    const paths = new Set<string>();
    for (const b of blocks) {
      for (const m of field(b, "Where").matchAll(/`((?:src|erudent-design)\/[^`:\s]+)(?::\d+(?:-\d+)?)?`/g)) {
        paths.add(m[1]);
      }
    }
    expect(paths.size).toBeGreaterThan(0);
    for (const p of paths) {
      expect(existsSync(`${ROOT}${p}`), `missing file: ${p}`).toBe(true);
    }
  });

  test("Shared covers tokens, header, footer, buttons, cards, type and layout", () => {
    const shared = section(load(), "Shared").toLowerCase();
    for (const area of ["token", "header", "footer", "button", "card", "type", "layout"]) {
      expect(shared, `Shared does not cover ${area}`).toContain(area);
    }
    expect(shared).toContain("src/app/tokens.css");
    expect(shared).toContain("src/components/siteheader.tsx");
    expect(shared).toContain("src/components/sitefooter.tsx");
  });
});
