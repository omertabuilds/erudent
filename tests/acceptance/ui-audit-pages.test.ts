import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

// Definition of done for the per-page audit sections in docs/ui-audit.md.

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const FILE = `${ROOT}docs/ui-audit.md`;

const ROUTES = [
  "/play",
  "/match/[id]",
  "/practice",
  "/sprint",
  "/sprint/history",
  "/rankings",
  "/u/[username]",
  "/settings",
];

function load(): string {
  return existsSync(FILE) ? readFileSync(FILE, "utf8").replace(/\r\n/g, "\n") : "";
}

interface Section {
  heading: string;
  body: string;
}

function sections(doc: string): Section[] {
  const out: Section[] = [];
  const re = /^##[ \t]+(.*)$/gm;
  const hits: { heading: string; start: number; end: number }[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(doc))) hits.push({ heading: m[1], start: m.index, end: m.index + m[0].length });
  hits.forEach((h, i) => {
    const stop = i + 1 < hits.length ? hits[i + 1].start : doc.length;
    out.push({ heading: h.heading, body: doc.slice(h.end, stop) });
  });
  return out;
}

function named(doc: string, name: string): string {
  const s = sections(doc).find((x) => new RegExp(`^${name}\\b`, "i").test(x.heading.trim()));
  return s ? s.body : "";
}

function pageSection(doc: string, route: string): string | null {
  const s = sections(doc).find((x) => x.heading.includes("`" + route + "`"));
  return s ? s.body : null;
}

function findings(body: string): { id: string; block: string }[] {
  return body
    .split(/^###[ \t]+/m)
    .slice(1)
    .map((p) => {
      const m = /^([A-Z]+\d+)\./.exec(p);
      return m ? { id: m[1], block: p } : null;
    })
    .filter((x): x is { id: string; block: string } => x !== null);
}

function field(block: string, name: string): string {
  const m = new RegExp(`\\*\\*${name}:\\*\\*(.*)$`, "im").exec(block);
  return m ? m[1].trim() : "";
}

describe("docs/ui-audit.md page sections", () => {
  test("every page has its own ## section with the route in backticks", () => {
    const doc = load();
    for (const r of ROUTES) {
      expect(pageSection(doc, r), `no '## ' section heading containing \`${r}\``).not.toBeNull();
    }
  });

  test("each page section has well-formed findings citing real source files", () => {
    const doc = load();
    for (const r of ROUTES) {
      const body = pageSection(doc, r) ?? "";
      const fs = findings(body).filter((f) => !/^S\d+$/.test(f.id));
      expect(fs.length, `${r}: needs at least one non-S finding`).toBeGreaterThanOrEqual(1);
      for (const { id, block } of fs) {
        expect(field(block, "Rank").toLowerCase(), `${r} ${id}: Rank`).toMatch(/^(high|medium|low)\b/);
        const where = field(block, "Where");
        expect(field(block, "Rule"), `${r} ${id}: Rule`).not.toBe("");
        const fix = field(block, "Fix");
        expect(fix, `${r} ${id}: Fix`).not.toBe("");
        expect(fix, `${r} ${id}: raw colour in fix`).not.toMatch(
          /#[0-9a-fA-F]{3,8}\b|\b(rgb|rgba|hsl|hsla|oklch)\(/,
        );
        const paths = [...where.matchAll(/`(src\/[^`:\s]+)(?::\d+(?:-\d+)?)?`/g)].map((m) => m[1]);
        expect(paths.length, `${r} ${id}: Where cites no src/ path`).toBeGreaterThan(0);
        for (const p of paths) {
          expect(existsSync(`${ROOT}${p}`), `${r} ${id}: missing file ${p}`).toBe(true);
        }
      }
    }
  });

  test("finding ids are unique across the document", () => {
    const doc = load();
    const ids = findings(doc).map((f) => f.id);
    const pageIds = ROUTES.flatMap((r) => findings(pageSection(doc, r) ?? "").map((f) => f.id));
    expect(pageIds.length).toBeGreaterThanOrEqual(ROUTES.length);
    expect(new Set(ids).size, `duplicate ids: ${ids.join(", ")}`).toBe(ids.length);
  });

  test("each page section points to shared findings by id", () => {
    const doc = load();
    for (const r of ROUTES) {
      const body = pageSection(doc, r) ?? "";
      expect(body, `${r}: does not reference any Shared finding (S<n>)`).toMatch(/\bS\d+\b/);
    }
  });

  test("the /sprint section covers the results state", () => {
    const body = (pageSection(load(), "/sprint") ?? "").toLowerCase();
    expect(body).toContain("results");
  });

  test("Summary lists every page finding id", () => {
    const doc = load();
    const summary = named(doc, "Summary");
    const pageIds = ROUTES.flatMap((r) => findings(pageSection(doc, r) ?? "").map((f) => f.id));
    expect(pageIds.length).toBeGreaterThan(0);
    for (const id of pageIds) {
      expect(summary, `Summary is missing ${id}`).toMatch(new RegExp(`\\|\\s*${id}\\s*\\|`));
    }
  });

  test("Screenshots section lists 1440/390 dark/light for every page, as TODO or existing files", () => {
    const shots = named(load(), "Screenshots");
    expect(shots.trim().length, "missing '## Screenshots'").toBeGreaterThan(0);
    for (const w of ["1440", "390"]) expect(shots).toContain(w);
    expect(shots.toLowerCase()).toContain("dark");
    expect(shots.toLowerCase()).toContain("light");
    for (const r of ROUTES) expect(shots, `Screenshots does not mention ${r}`).toContain(r);
    const images = [...shots.matchAll(/!?\[[^\]]*\]\(([^)\s]+)\)/g)].map((m) => m[1]);
    if (images.length === 0) {
      expect(shots).toMatch(/TODO/);
    }
    for (const p of images) {
      const rel = p.startsWith("docs/") ? p : `docs/${p.replace(/^\.\//, "")}`;
      expect(existsSync(`${ROOT}${rel}`), `missing screenshot ${p}`).toBe(true);
    }
  });

  test("Coverage section confirms every page is covered", () => {
    const cov = named(load(), "Coverage");
    expect(cov.trim().length, "missing '## Coverage'").toBeGreaterThan(0);
    for (const r of ROUTES) {
      expect(cov, `Coverage does not list \`${r}\``).toContain("`" + r + "`");
    }
  });
});
