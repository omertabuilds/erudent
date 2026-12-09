import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import * as profile from "@/lib/profile";

// Definition of done: malformed % escapes in /u/[username] give a 404 instead of crashing.

const PAGE = fileURLToPath(new URL("../../src/app/u/[username]/page.tsx", import.meta.url));

function helper(): (value: string) => string | null {
  const fn = (profile as unknown as Record<string, unknown>).safeDecode;
  expect(typeof fn, "src/lib/profile.ts should export safeDecode").toBe("function");
  return fn as (value: string) => string | null;
}

describe("safeDecode", () => {
  test("decodes valid input like decodeURIComponent", () => {
    const safeDecode = helper();
    expect(safeDecode("alice")).toBe("alice");
    expect(safeDecode("al%2Eice")).toBe("al.ice");
    expect(safeDecode("%C3%A9")).toBe("é");
    expect(safeDecode("")).toBe("");
  });

  test.each(["%", "abc%", "%E0%A4%A", "abc%ZZ", "%C3", "%FF"])("returns null for malformed %s", (value) => {
    expect(helper()(value)).toBeNull();
  });
});

describe("/u/[username] page", () => {
  const page = readFileSync(PAGE, "utf8");

  test("never calls decodeURIComponent directly, uses safeDecode from @/lib/profile", () => {
    expect(page).not.toMatch(/decodeURIComponent\(/);
    expect(page).toMatch(/import\s*\{[^}]*\bsafeDecode\b[^}]*\}\s*from\s*["']@\/lib\/profile["']/);
  });

  test("generateMetadata calls notFound()", () => {
    const start = page.indexOf("generateMetadata");
    const end = page.indexOf("export default");
    expect(start).toBeGreaterThan(-1);
    expect(page.slice(start, end > start ? end : undefined)).toMatch(/notFound\(\)/);
  });
});
