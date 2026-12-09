import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

// Definition of done for the ?next= open-redirect fix.

const path = (p: string) => fileURLToPath(new URL(`../../${p}`, import.meta.url));
const FILE = path("src/lib/safe-next.ts");

type Mod = { safeNext: (value: string | null | undefined, fallback?: string) => string };

async function load(): Promise<Mod> {
  expect(existsSync(FILE), "src/lib/safe-next.ts should exist").toBe(true);
  const mod = (await import(/* @vite-ignore */ FILE)) as Mod;
  expect(typeof mod.safeNext).toBe("function");
  return mod;
}

describe("safeNext", () => {
  test("valid same-site paths come back unchanged", async () => {
    const { safeNext } = await load();
    for (const p of ["/", "/play", "/u/alice", "/u/alice?tab=duels#recent", "/redeem/ABC123", "/u/a%20b", "/onboarding/rename?next=%2Fplay"]) {
      expect(safeNext(p), p).toBe(p);
    }
  });

  test("missing values get the /play default, or the given fallback", async () => {
    const { safeNext } = await load();
    expect(safeNext(null)).toBe("/play");
    expect(safeNext(undefined)).toBe("/play");
    expect(safeNext("")).toBe("/play");
    expect(safeNext("//evil.com", "/home")).toBe("/home");
    expect(safeNext("/sprint", "/home")).toBe("/sprint");
  });

  test.each([
    ["protocol-relative", "//evil.com"],
    ["protocol-relative with path", "//evil.com/play"],
    ["triple slash", "///evil.com"],
    ["slash backslash", "/\\evil.com"],
    ["backslash slash", "\\/evil.com"],
    ["backslash inside", "/a\\b"],
    ["encoded slashes", "/%2F%2Fevil.com"],
    ["encoded slash, lowercase", "/%2fevil.com"],
    ["encoded backslash", "/%5Cevil.com"],
    ["encoded backslash, lowercase", "/%5cevil.com"],
    ["encoded newline", "/%0Aevil"],
    ["malformed escape", "/%"],
    ["absolute https", "https://evil.com"],
    ["absolute http with path", "http://evil.com/play"],
    ["uppercase scheme", "HTTPS://evil.com"],
    ["bare host", "evil.com"],
    ["relative without slash", "play"],
    ["javascript", "javascript:alert(1)"],
    ["javascript mixed case", "JavaScript:alert(1)"],
    ["leading space", " /play"],
    ["newline", "/play\n"],
    ["tab", "/\tevil.com"],
    ["nul", "/play\u0000"],
    ["del", "/play\u007f"],
  ])("rejects %s", async (_name, value) => {
    const { safeNext } = await load();
    expect(safeNext(value)).toBe("/play");
  });
});

describe("call sites use the helper", () => {
  test.each([
    "src/app/auth/callback/route.ts",
    "src/app/onboarding/rename/page.tsx",
    "src/components/GoogleSignIn.tsx",
    "src/components/UsernameField.tsx",
  ])("%s imports safe-next and drops the inline check", (file) => {
    const code = readFileSync(path(file), "utf8");
    expect(code).toMatch(/from\s+["']@\/lib\/safe-next["']/);
    expect(code).not.toMatch(/startsWith\(\s*["']\/\/["']\s*\)/);
  });

  test("unit tests were added in tests/safe-next.test.ts", () => {
    expect(existsSync(path("tests/safe-next.test.ts"))).toBe(true);
  });
});
