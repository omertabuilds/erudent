import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

// Definition of done for the landing/auth/rules/404/error UI audit sections.

const FILE = fileURLToPath(new URL("../../docs/ui-audit.md", import.meta.url));
const doc = existsSync(FILE) ? readFileSync(FILE, "utf8").replace(/\r\n/g, "\n") : "";
const lines = doc.split("\n");

type Section = { heading: string; body: string };

function headingLevel(line: string): number {
  const m = /^(#{1,6})\s/.exec(line);
  return m ? m[1].length : 0;
}

// The first heading (## to ####) whose text matches, with its body up to the
// next heading of the same or a higher level.
function section(match: (text: string) => boolean): Section | null {
  for (let i = 0; i < lines.length; i++) {
    const level = headingLevel(lines[i]);
    if (level < 2 || level > 4) continue;
    const text = lines[i].replace(/^#+\s*/, "");
    if (!match(text)) continue;
    const body: string[] = [];
    for (let j = i + 1; j < lines.length; j++) {
      const l = headingLevel(lines[j]);
      if (l > 0 && l <= level) break;
      body.push(lines[j]);
    }
    return { heading: text, body: body.join("\n") };
  }
  return null;
}

const PAGES: Record<string, (t: string) => boolean> = {
  landing: (t) => /\blanding\b/i.test(t),
  login: (t) => /\/login\b/.test(t),
  onboarding: (t) => /\/onboarding\b/.test(t) && !/\/onboarding\/rename/.test(t),
  rename: (t) => /\/onboarding\/rename\b/.test(t),
  rules: (t) => /\/rules\b/.test(t),
  notFound: (t) => /\b404\b/.test(t),
  error: (t) => /error\.tsx|error page/i.test(t) && !/\b404\b/.test(t),
};

describe("docs/ui-audit.md page sections", () => {
  test("the audit file exists", () => {
    expect(existsSync(FILE)).toBe(true);
  });

  for (const [name, match] of Object.entries(PAGES)) {
    describe(name, () => {
      test("has its own section", () => {
        expect(section(match)).not.toBeNull();
      });

      test("has a ranked finding with a fix", () => {
        const body = section(match)?.body ?? "";
        expect(body).toMatch(/\bP[0-3]\b/);
        expect(body).toMatch(/\bFix:/);
      });

      test("reports sideways scroll at 768 and 320", () => {
        const body = section(match)?.body ?? "";
        expect(body).toMatch(/\b768\b/);
        expect(body).toMatch(/\b320\b/);
        expect(body).toMatch(/sideways scroll/i);
      });

      test("lists 1440/390 dark and light screenshots, captured or TODO", () => {
        const body = section(match)?.body ?? "";
        const linked = [...body.matchAll(/(?:\(|\s)((?:docs\/)?ui-audit\/[\w.-]+\.png)/g)].map((m) =>
          fileURLToPath(new URL(`../../${m[1].startsWith("docs/") ? m[1] : `docs/${m[1]}`}`, import.meta.url)),
        );
        const captured = linked.length > 0 && linked.every((p) => existsSync(p));
        const todo = /TODO screenshots:/i.test(body);
        expect(captured || todo).toBe(true);
        expect(body).toMatch(/\b1440\b/);
        expect(body).toMatch(/\b390\b/);
        expect(body).toMatch(/\bdark\b/i);
        expect(body).toMatch(/\blight\b/i);
      });
    });
  }
});
