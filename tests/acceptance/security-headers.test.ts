import { describe, expect, test } from "vitest";
import nextConfig from "../../next.config";

// Security headers on every route, set in next.config.ts.

type Rule = { source: string; headers: { key: string; value: string }[]; has?: unknown; missing?: unknown };

async function rules(): Promise<Rule[]> {
  expect(typeof nextConfig.headers).toBe("function");
  return (await nextConfig.headers!()) as Rule[];
}

async function catchAll(): Promise<Rule> {
  const all = await rules();
  const rule = all.find((r) => r.source === "/(.*)");
  expect(rule).toBeDefined();
  return rule!;
}

describe("security headers", () => {
  test("one unconditional rule covers every route", async () => {
    const rule = await catchAll();
    expect(rule.has).toBeUndefined();
    expect(rule.missing).toBeUndefined();
    const re = new RegExp(`^${rule.source}$`);
    for (const path of ["/", "/match/123e4567", "/api/x/y", "/u/someone", "/auth/callback"]) {
      expect(re.test(path)).toBe(true);
    }
  });

  test("exactly the four headers with exact values", async () => {
    const rule = await catchAll();
    const map = Object.fromEntries(rule.headers.map((h) => [h.key, h.value]));
    expect(map).toEqual({
      "X-Frame-Options": "DENY",
      "Content-Security-Policy": "frame-ancestors 'none'",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin",
    });
  });

  test("no header key is set twice", async () => {
    const keys = (await rules()).flatMap((r) => r.headers.map((h) => h.key.toLowerCase()));
    expect(keys.length).toBeGreaterThan(0);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
