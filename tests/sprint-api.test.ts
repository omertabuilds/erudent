import { FunctionsHttpError, type SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, test, vi } from "vitest";
import { api, friendlyError } from "@/lib/erudent";
import { DEFAULT_SPRINT_SETTINGS } from "@/lib/sprint";

function fake(result: { data: unknown; error: unknown }) {
  const invoke = vi.fn(async () => result);
  return { sb: { functions: { invoke } } as unknown as SupabaseClient, invoke };
}

const httpError = (body: string, status = 400) => new FunctionsHttpError(new Response(body, { status }));

const started = { runId: "r1", seed: "s1", settings: DEFAULT_SPRINT_SETTINGS, startedAt: "2026-12-01T00:00:00Z" };
const keylog = [{ t: 50, k: "7" }];
const clientMeta = { tabSwitches: 0, pasteAttempts: 0, userAgent: "vitest" };

describe("api.startSprint", () => {
  test("without settings sends no settings key", async () => {
    const { sb, invoke } = fake({ data: started, error: null });
    expect(await api.startSprint(sb, "zetamac")).toEqual(started);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith("sprint", { body: { action: "start", preset: "zetamac" } });
    const body = (invoke.mock.calls[0] as unknown[])[1] as { body: Record<string, unknown> };
    expect("settings" in body.body).toBe(false);
  });

  test("with settings passes them through", async () => {
    const { sb, invoke } = fake({ data: started, error: null });
    await api.startSprint(sb, "custom", DEFAULT_SPRINT_SETTINGS);
    expect(invoke).toHaveBeenCalledWith("sprint", {
      body: { action: "start", preset: "custom", settings: DEFAULT_SPRINT_SETTINGS },
    });
  });

  test("uses the body's message when there is no error field", async () => {
    const { sb } = fake({ data: null, error: httpError(JSON.stringify({ message: "invalid_preset" })) });
    await expect(api.startSprint(sb, "zetamac")).rejects.toThrow("invalid_preset");
  });
});

describe("api.submitSprint", () => {
  test("sends the submit body and returns the server's result", async () => {
    const result = { score: 3, status: "rejected", reason: "replay_mismatch", isPB: false };
    const { sb, invoke } = fake({ data: result, error: null });
    expect(await api.submitSprint(sb, "r9", keylog, clientMeta)).toEqual(result);
    expect(invoke).toHaveBeenCalledWith("sprint", { body: { action: "submit", runId: "r9", keylog, clientMeta } });
  });

  test("an HTTP error code becomes the Error message and a friendly text", async () => {
    const { sb } = fake({ data: null, error: httpError(JSON.stringify({ error: "run_not_pending" }), 409) });
    const err = await api.submitSprint(sb, "r9", keylog, clientMeta).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe("run_not_pending");
    expect(friendlyError(err)).toBe("That run is already over. Start a new one.");
  });

  test("a non-JSON body falls back to the client's message", async () => {
    const error = httpError("<html>bad gateway</html>", 502);
    const { sb } = fake({ data: null, error });
    await expect(api.submitSprint(sb, "r9", keylog, clientMeta)).rejects.toThrow(error.message);
  });

  test("a JSON body without a code falls back to the client's message", async () => {
    const error = httpError(JSON.stringify({ error: "" }));
    const { sb } = fake({ data: null, error });
    await expect(api.submitSprint(sb, "r9", keylog, clientMeta)).rejects.toThrow(error.message);
  });
});

describe("friendlyError for sprint codes", () => {
  test("each code keeps its own message", () => {
    const codes = ["invalid_action", "invalid_preset", "invalid_settings", "invalid_keylog", "run_not_found", "run_not_pending", "run_expired"];
    const texts = codes.map((c) => friendlyError(new Error(c)));
    expect(new Set(texts).size).toBe(codes.length);
  });

  test("existing codes still win where they did", () => {
    expect(friendlyError(new Error("rate_limited"))).not.toBe("Something went wrong. Try again.");
    expect(friendlyError(new Error("not_signed_in"))).toBe("Sign in first.");
    expect(friendlyError(new Error("no_profile"))).toBe("Finish setting up your profile first.");
  });
});
