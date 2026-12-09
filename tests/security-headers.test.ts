import { describe, expect, it } from "vitest";
import nextConfig from "../next.config";

describe("next.config security headers", () => {
  it("sends the four security headers on every route", async () => {
    const rules = await nextConfig.headers!();
    expect(rules).toHaveLength(1);
    const [rule] = rules;
    expect(rule.source).toBe("/(.*)");

    const re = new RegExp("^" + rule.source + "$");
    for (const path of ["/", "/match/abc", "/api/x"]) {
      expect(re.test(path)).toBe(true);
    }

    const value = (key: string) => rule.headers.find((h) => h.key === key)?.value;
    expect(value("X-Frame-Options")).toBe("DENY");
    expect(value("Content-Security-Policy")).toBe("frame-ancestors 'none'");
    expect(value("X-Content-Type-Options")).toBe("nosniff");
    expect(value("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
    expect(rule.headers).toHaveLength(4);

    const keys = rule.headers.map((h) => h.key.toLowerCase());
    expect(new Set(keys).size).toBe(keys.length);
  });
});
