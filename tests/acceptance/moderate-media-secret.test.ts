import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import * as handler from "../../supabase/functions/moderate-media/handler";
import type { MediaDeps } from "../../supabase/functions/moderate-media/handler";

// moderate-media: the reviewer secret is compared in constant time.

const SECRET = "a-long-review-secret";

type Eq = (a: string, b: string) => boolean;
const eq = () => {
  const fn = (handler as unknown as Record<string, unknown>).constantTimeEqual;
  expect(typeof fn).toBe("function");
  return fn as Eq;
};

function deps(reviewSecret: string | null = SECRET): MediaDeps {
  return {
    getUserId: vi.fn(async () => null),
    loadReview: vi.fn(async () => null),
    download: vi.fn(async () => new Uint8Array()),
    moderate: vi.fn(async () => ({ flagged: false, scores: {} })),
    publish: vi.fn(async () => {}),
    unpublish: vi.fn(async () => {}),
    finish: vi.fn(async () => ({ remove: [] })),
    removePending: vi.fn(async () => {}),
    sweep: vi.fn(async () => {}),
    pendingQueue: vi.fn(async () => []),
    previewUrl: vi.fn(async () => null),
    reviewSecret,
    now: () => 1_800_000_000_000,
  };
}

const list = (secret: string) =>
  new Request("http://x/moderate-media", {
    method: "POST",
    headers: { "x-review-secret": secret },
    body: JSON.stringify({ list: true }),
  });

describe("constantTimeEqual", () => {
  test("equal strings match", () => {
    expect(eq()(SECRET, SECRET)).toBe(true);
    expect(eq()("", "")).toBe(true);
  });

  test("different strings of the same length don't", () => {
    expect(eq()(SECRET, SECRET.slice(0, -1) + "X")).toBe(false);
    expect(eq()("X" + SECRET.slice(1), SECRET)).toBe(false);
  });

  test("different lengths don't, in either order", () => {
    expect(eq()(SECRET.slice(0, 10), SECRET)).toBe(false);
    expect(eq()(SECRET, SECRET + "x")).toBe(false);
    expect(eq()("", SECRET)).toBe(false);
    expect(eq()(SECRET, "")).toBe(false);
  });

  test("compares bytes, not loose unicode equality", () => {
    expect(eq()("café-secret-1234567", "café-secret-1234567")).toBe(false);
  });
});

describe("reviewer secret in the handler", () => {
  test("no plain === comparison against the configured secret is left", () => {
    const src = readFileSync(join(__dirname, "../../supabase/functions/moderate-media/handler.ts"), "utf8");
    expect(src).not.toMatch(/={2,3}\s*deps\.reviewSecret\b(?!\s*\.)/);
    expect(src).not.toMatch(/deps\.reviewSecret\s*={2,3}\s*(?!null\b)/);
    expect(src).toMatch(/constantTimeEqual\(/);
  });

  test("the correct secret is accepted", async () => {
    expect((await handler.handleModerateMedia(list(SECRET), deps())).status).toBe(200);
  });

  test("a wrong or wrong-length secret gets 403", async () => {
    for (const s of [SECRET.slice(0, -1) + "X", SECRET.slice(0, 5), SECRET + "x", ""]) {
      expect((await handler.handleModerateMedia(list(s), deps())).status).toBe(403);
    }
  });

  test("the 16-character minimum still holds", async () => {
    const fifteen = "x".repeat(15);
    expect((await handler.handleModerateMedia(list(fifteen), deps(fifteen))).status).toBe(403);
    const sixteen = "y".repeat(16);
    expect((await handler.handleModerateMedia(list(sixteen), deps(sixteen))).status).toBe(200);
    expect((await handler.handleModerateMedia(list(SECRET), deps(null))).status).toBe(403);
  });
});
