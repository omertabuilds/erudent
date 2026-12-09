import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

// Definition of done for the new db tests: tests/db/matchmaking.test.ts covers join_queue
// (pairing, re-join while queued, ghost fallback) and friend matches (happy path, invalid code, own match).

const FILE = join(__dirname, "../db/matchmaking.test.ts");

const code = () =>
  readFileSync(FILE, "utf8")
    .replace(/\r\n/g, "\n")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

describe("tests/db/matchmaking.test.ts", () => {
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

  test("calls join_queue, create_friend_match and join_friend_match", () => {
    expect(existsSync(FILE)).toBe(true);
    const src = code();
    for (const fn of ["join_queue", "create_friend_match", "join_friend_match"]) {
      expect(src).toMatch(new RegExp(`["'\`]${fn}["'\`]`));
    }
  });

  test("covers the ghost fallback and the invalid-code error", () => {
    expect(existsSync(FILE)).toBe(true);
    const src = code();
    expect(src).toMatch(/is_ghost/);
    expect(src).toMatch(/async/);
    expect(src).toMatch(/invalid_code/);
  });

  test("has at least 8 tests", () => {
    expect(existsSync(FILE)).toBe(true);
    const n = (code().match(/\b(?:test|it)\(\s*["'`]/g) ?? []).length;
    expect(n).toBeGreaterThanOrEqual(8);
  });
});
