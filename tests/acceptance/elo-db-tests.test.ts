import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

// Definition of done for the new db tests: tests/db/elo.test.ts covers Elo in private.finish_match:
// win/loss/draw deltas, ghost (async) matches, void and forfeit outcomes, and idempotency.

const FILE = join(__dirname, "../db/elo.test.ts");

const code = () =>
  readFileSync(FILE, "utf8")
    .replace(/\r\n/g, "\n")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

describe("tests/db/elo.test.ts", () => {
  test("exists", () => {
    expect(existsSync(FILE)).toBe(true);
  });

  test("uses the shared harness, with a 180 s timeout on the hook that creates the database", () => {
    expect(existsSync(FILE)).toBe(true);
    const src = code();
    expect(src).toMatch(/from\s+["']\.\/harness["']/);
    const setup = src.split(/\bdescribe\(/)[0];
    expect(setup).toMatch(/\bbefore(?:Each|All)\(\s*async[\s\S]*?createDb\(\)[\s\S]*?,\s*180_?000\s*,?\s*\)/);
  });

  test("exercises finish_match and covers draw, void, forfeit and ghost matches", () => {
    expect(existsSync(FILE)).toBe(true);
    const src = code();
    expect(src).toMatch(/finish_match/);
    expect(src).toMatch(/draw/);
    expect(src).toMatch(/void/);
    expect(src).toMatch(/forfeit/);
    expect(src).toMatch(/is_ghost|ghost/);
  });

  test("pins exact ratings for an even 900 vs 900 placement match (K = 80): 940 and 860", () => {
    expect(existsSync(FILE)).toBe(true);
    const src = code();
    expect(src).toMatch(/\b940\b/);
    expect(src).toMatch(/\b860\b/);
  });

  test("has at least 7 tests", () => {
    expect(existsSync(FILE)).toBe(true);
    const n = (code().match(/\b(?:test|it)\(\s*["'`]/g) ?? []).length;
    expect(n).toBeGreaterThanOrEqual(7);
  });
});
