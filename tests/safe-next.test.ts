import { describe, expect, test } from "vitest";
import { safeNext } from "@/lib/safe-next";

// ?next= must only ever send a player to a path on this site.

describe("safeNext", () => {
  test("valid paths with queries and fragments come back unchanged", () => {
    for (const p of ["/play", "/", "/u/alice?tab=duels#recent", "/u/a%20b", "/onboarding/rename?next=%2Fplay"]) {
      expect(safeNext(p)).toBe(p);
    }
  });

  test("missing values fall back", () => {
    expect(safeNext(null)).toBe("/play");
    expect(safeNext(undefined)).toBe("/play");
    expect(safeNext("")).toBe("/play");
    expect(safeNext("https://evil.com", "/home")).toBe("/home");
  });

  test.each([
    ["protocol-relative", "//evil.com"],
    ["backslash", "/\\evil.com"],
    ["encoded slashes", "/%2F%2Fevil.com"],
    ["encoded backslash", "/%5Cevil.com"],
    ["absolute URL", "https://evil.com"],
    ["javascript", "javascript:alert(1)"],
    ["newline", "/play\n"],
    ["encoded newline", "/%0Aevil"],
    ["nul", "/play\u0000"],
    ["malformed escape", "/%E0%A4%A"],
  ])("rejects %s", (_name, value) => {
    expect(safeNext(value)).toBe("/play");
  });
});
