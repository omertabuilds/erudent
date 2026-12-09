import { describe, expect, test } from "vitest";
import { safeNext } from "@/lib/safe-next";

describe("safeNext", () => {
  test("keeps plain paths on this site", () => {
    expect(safeNext("/play")).toBe("/play");
    expect(safeNext("/join/ABC123")).toBe("/join/ABC123");
    expect(safeNext("/onboarding/rename?next=%2Fplay")).toBe("/onboarding/rename?next=%2Fplay");
    expect(safeNext("/u/alice#recent")).toBe("/u/alice#recent");
  });

  test("falls back when there is nothing usable", () => {
    expect(safeNext(null)).toBe("/play");
    expect(safeNext(undefined)).toBe("/play");
    expect(safeNext("")).toBe("/play");
    expect(safeNext("play")).toBe("/play");
    expect(safeNext("x", "/home")).toBe("/home");
  });

  test("refuses anything a browser would read as another host", () => {
    for (const bad of [
      "//evil.com",
      "/\\evil.com",
      "/\\/evil.com",
      "\\\\evil.com",
      "https://evil.com",
      "javascript:alert(1)",
      "/\t/evil.com",
      "/\n/evil.com",
      "/\r\n//evil.com",
    ]) {
      expect(safeNext(bad), bad).toBe("/play");
    }
  });

  test("refuses absurdly long values", () => {
    expect(safeNext("/" + "a".repeat(5000))).toBe("/play");
  });
});
