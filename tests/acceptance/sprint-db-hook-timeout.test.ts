import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

// PGlite setup can exceed the global 60 s hook timeout on a busy machine.

const source = readFileSync(join(__dirname, "../db/sprint_runs.test.ts"), "utf8")
  .replace(/\r\n/g, "\n")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/\/\/.*$/gm, "");

describe("sprint DB tests", () => {
  test("the hook that creates the database has an explicit 180 s timeout", () => {
    // Everything before the first describe: the setup hook lives here.
    const setup = source.split(/\bdescribe\(/)[0];
    expect(setup).toMatch(/\bbefore(?:Each|All)\(\s*async[\s\S]*?createDb\(\)[\s\S]*?,\s*180_?000\s*,?\s*\)/);
  });

  test("the new columns and the expired status stay covered", () => {
    for (const word of ["ended_at", "op", "display", "expired"]) {
      expect(source).toMatch(new RegExp(`\\b${word}\\b`));
    }
  });
});
