import { FunctionsHttpError, type SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, test, vi } from "vitest";
import { api, friendlyError } from "@/lib/erudent";
import { DEFAULT_SPRINT_SETTINGS } from "@/lib/sprint";

const GENERIC = "Something went wrong. Try again.";

function fake(result: { data: unknown; error: unknown }) {
  const invoke = vi.fn(async () => result);
  return { sb: { functions: { invoke } } as unknown as SupabaseClient, invoke };
}

const httpError = (body: string) => new FunctionsHttpError(new Response(body, { status: 400 }));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const a = api as any;

describe("api.startSprint", () => {
  const started = { runId: "r1", seed: "s1", settings: DEFAULT_SPRINT_SETTINGS, startedAt: "2026-12-01T00:00:00Z" };

  test("invokes the sprint function with a start body and returns its data", async () => {
    expect(typeof a.startSprint).toBe("function");
    const { sb, invoke } = fake({ data: started, error: null });
    expect(await a.startSprint(sb, "zetamac")).toEqual(started);
    expect(invoke).toHaveBeenCalledWith("sprint", { body: { action: "start", preset: "zetamac" } });
    const body = (invoke.mock.calls[0] as unknown[])[1] as { body: Record<string, unknown> };
    expect(Object.keys(body.body)).not.toContain("settings");
  });

  test("passes custom settings through", async () => {
    expect(typeof a.startSprint).toBe("function");
    const { sb, invoke } = fake({ data: started, error: null });
    await a.startSprint(sb, "custom", DEFAULT_SPRINT_SETTINGS);
    expect(invoke).toHaveBeenCalledWith("sprint", {
      body: { action: "start", preset: "custom", settings: DEFAULT_SPRINT_SETTINGS },
    });
  });

  test("throws the function's JSON error code", async () => {
    expect(typeof a.startSprint).toBe("function");
    const { sb } = fake({ data: null, error: httpError(JSON.stringify({ error: "rate_limited" })) });
    const err = await a.startSprint(sb, "zetamac").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe("rate_limited");
    expect(friendlyError(err)).toBe(friendlyError(new Error("rate_limited")));
    expect(friendlyError(err)).not.toBe(GENERIC);
  });
});

describe("api.submitSprint", () => {
  const keylog = [
    { t: 120, k: "4" },
    { t: 300, k: "2" },
  ];
  const clientMeta = { tabSwitches: 1, pasteAttempts: 0, userAgent: "test" };

  test("invokes the sprint function with a submit body and returns its data", async () => {
    expect(typeof a.submitSprint).toBe("function");
    const result = { score: 12, status: "verified", isPB: true };
    const { sb, invoke } = fake({ data: result, error: null });
    expect(await a.submitSprint(sb, "r1", keylog, clientMeta)).toEqual(result);
    expect(invoke).toHaveBeenCalledWith("sprint", { body: { action: "submit", runId: "r1", keylog, clientMeta } });
  });

  test("throws the function's JSON error code", async () => {
    expect(typeof a.submitSprint).toBe("function");
    const { sb } = fake({ data: null, error: httpError(JSON.stringify({ error: "run_expired" })) });
    await expect(a.submitSprint(sb, "r1", keylog, clientMeta)).rejects.toThrow("run_expired");
  });

  test("falls back to the client's message when the body isn't JSON", async () => {
    expect(typeof a.submitSprint).toBe("function");
    const error = httpError("not json");
    const { sb } = fake({ data: null, error });
    await expect(a.submitSprint(sb, "r1", keylog, clientMeta)).rejects.toThrow(error.message);
  });

  test("other errors throw their message", async () => {
    expect(typeof a.submitSprint).toBe("function");
    const { sb } = fake({ data: null, error: new Error("offline") });
    await expect(a.submitSprint(sb, "r1", keylog, clientMeta)).rejects.toThrow("offline");
  });
});

describe("friendlyError for the sprint function's codes", () => {
  test.each([
    "invalid_action",
    "invalid_preset",
    "invalid_settings",
    "invalid_keylog",
    "run_not_found",
    "run_not_pending",
    "run_expired",
  ])("%s has a plain message", (code) => {
    const text = friendlyError(new Error(code));
    expect(text).not.toBe(GENERIC);
    expect(text).not.toContain(code);
  });
});
