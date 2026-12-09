import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

// Definition of done: tests/mastery.test.ts and tests/db/mastery.test.ts cover the mastery paths
// that had no test: out-of-range tiers, the 'tried' tier state, void matches, re-tiered questions.

const strip = (s: string) =>
  s.replace(/\r\n/g, "\n").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const unit = () => strip(readFileSync(join(__dirname, "../mastery.test.ts"), "utf8"));
const dbSrc = () => strip(readFileSync(join(__dirname, "../db/mastery.test.ts"), "utf8"));
const count = (src: string) => (src.match(/\b(?:test|it)\(\s*["'`]/g) ?? []).length;

describe("unit: tests/mastery.test.ts", () => {
  test("has at least 12 tests (was 8)", () => {
    expect(count(unit())).toBeGreaterThanOrEqual(12);
  });

  test("covers rows with a tier outside 1–6 (0 or 7)", () => {
    expect(unit()).toMatch(/tier:\s*(?:0|7)\b/);
  });

  test("covers the 'tried' tier-label state (answered, under 60%)", () => {
    expect(unit()).toMatch(/["']tried["']/);
  });

  test("covers pulses for the selected topic", () => {
    expect(unit()).toMatch(/\.pulses\b(?![\s\S]{0,20}toHaveLength\(0\))/);
  });
});

describe("db: tests/db/mastery.test.ts", () => {
  test("has at least 8 tests (was 6)", () => {
    expect(count(dbSrc())).toBeGreaterThanOrEqual(8);
  });

  test("covers void matches", () => {
    expect(dbSrc()).toMatch(/["']void["']/);
  });

  test("covers a re-tiered question moving its history", () => {
    expect(dbSrc()).toMatch(/update\s+questions\s+set\s+tier\b/i);
  });

  test("the hook that creates the database has an explicit 180 s timeout", () => {
    const setup = dbSrc().split(/\bdescribe\(/)[0];
    expect(setup).toMatch(/\bbefore(?:Each|All)\(\s*async[\s\S]*?createDb\(\)[\s\S]*?,\s*180_?000\s*,?\s*\)/);
  });
});
