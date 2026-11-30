import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

// Definition of done for capping vitest workers: too many parallel PGlite
// databases can crash the test gate.

const FILE = fileURLToPath(new URL("../../vitest.config.mts", import.meta.url));

// Only line comments are stripped: the include glob contains "/**/", so a
// block-comment regex would eat real config.
const config = readFileSync(FILE, "utf8")
  .replace(/\r\n/g, "\n")
  .replace(/(^|\s)\/\/.*$/gm, "$1");
const start = config.search(/\btest:\s*\{/);
const testBlock = start === -1 ? "" : config.slice(start);

describe("vitest config", () => {
  test("caps the test block at 2 workers", () => {
    expect(testBlock).toMatch(/\bmaxWorkers:\s*2\s*[,}\n]/);
  });

  test("keeps the existing test settings", () => {
    expect(testBlock).toContain("tests/**/*.test.ts");
    expect(testBlock).toMatch(/\benvironment:\s*["']node["']/);
    expect(testBlock).toMatch(/\btestTimeout:\s*60_?000\b/);
    expect(testBlock).toMatch(/\bhookTimeout:\s*60_?000\b/);
  });
});
