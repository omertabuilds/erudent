import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test, vi } from "vitest";
import { DEFAULT_SPRINT_SETTINGS, type SprintSettings } from "@/lib/sprint";

// Definition of done for the Sprint start/submit Edge Function.

const path = (p: string) => fileURLToPath(new URL(`../../${p}`, import.meta.url));
const HANDLER = path("supabase/functions/sprint/handler.ts");

function read(p: string): string {
  expect(existsSync(path(p)), `${p} should exist`).toBe(true);
  return readFileSync(path(p), "utf8");
}

type Handle = (req: Request, deps: unknown) => Promise<Response>;

async function load(): Promise<Handle> {
  expect(existsSync(HANDLER), "supabase/functions/sprint/handler.ts should exist").toBe(true);
  const mod = (await import(/* @vite-ignore */ HANDLER)) as Record<string, unknown>;
  expect(typeof mod.handleSprint).toBe("function");
  return mod.handleSprint as Handle;
}

const ME = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const RUN = "33333333-3333-4333-8333-333333333333";
const STARTED = "2026-01-01T00:00:00.000Z";
const T0 = Date.parse(STARTED);

/** Every answer is 8. */
const ONE: SprintSettings = { durationSec: 30, ops: { add: { aMin: 5, aMax: 5, bMin: 3, bMax: 3 } } };
const META = { tabSwitches: 0, pasteAttempts: 0, userAgent: "test-agent" };
const KEYLOG = [
  { t: 1000, k: "9" },
  { t: 1500, k: "Backspace" },
  { t: 2000, k: "8" },
  { t: 4000, k: "8" },
];

type Finish = {
  userId: string;
  runId: string;
  status: string;
  reason: string | null;
  score: number;
  answers: Record<string, unknown>[];
  keylog: unknown[];
  clientMeta: Record<string, unknown>;
};

function makeDeps(patch: { run?: Record<string, unknown> | null; elapsedMs?: number; user?: string | null } = {}) {
  const row = { id: RUN, user_id: ME, seed: "seed-1", settings: ONE, status: "pending", started_at: STARTED };
  return {
    getUserId: vi.fn(async (jwt: string) => (jwt === "good" ? (patch.user === undefined ? ME : patch.user) : null)),
    startRun: vi.fn(async (args: Record<string, unknown>) => {
      void args;
      return { runId: RUN, startedAt: STARTED };
    }),
    loadRun: vi.fn(async (id: string) => {
      if (patch.run === null || id !== RUN) return null;
      return { ...row, ...patch.run };
    }),
    finishRun: vi.fn(async (args: Finish) => {
      void args;
      return { isPB: true };
    }),
    now: () => T0 + (patch.elapsedMs ?? 35_000),
    randomSeed: vi.fn(() => "server-seed"),
  };
}

const post = (body: unknown, auth: string | null = "Bearer good") =>
  new Request("http://localhost/sprint", {
    method: "POST",
    headers: { "content-type": "application/json", ...(auth === null ? {} : { authorization: auth }) },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const submit = (patch: Record<string, unknown> = {}) =>
  post({ action: "submit", runId: RUN, keylog: KEYLOG, clientMeta: META, ...patch });

async function expectError(res: Response, status: number) {
  const body = (await res.json()) as { error?: unknown };
  expect(res.status, JSON.stringify(body)).toBe(status);
  expect(typeof body.error).toBe("string");
}

describe("auth", () => {
  test("no header or a bad token is 401, and nothing is touched", async () => {
    const handle = await load();
    for (const auth of [null, "Bearer bad"]) {
      const deps = makeDeps();
      await expectError(await handle(post({ action: "start", preset: "zetamac" }, auth), deps), 401);
      await expectError(
        await handle(post({ action: "submit", runId: RUN, keylog: KEYLOG, clientMeta: META }, auth), deps),
        401,
      );
      expect(deps.startRun).not.toHaveBeenCalled();
      expect(deps.finishRun).not.toHaveBeenCalled();
    }
  });
});

describe("start", () => {
  test("zetamac uses the default settings, a server seed and the caller's id, whatever the body says", async () => {
    const handle = await load();
    const deps = makeDeps();
    const body = { action: "start", preset: "zetamac", settings: ONE, seed: "mine", userId: OTHER, user_id: OTHER };
    const res = await handle(post(body), deps);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      runId: RUN,
      seed: "server-seed",
      settings: DEFAULT_SPRINT_SETTINGS,
      startedAt: STARTED,
    });
    expect(deps.startRun).toHaveBeenCalledTimes(1);
    expect(deps.startRun).toHaveBeenCalledWith({
      userId: ME,
      seed: "server-seed",
      preset: "zetamac",
      settings: DEFAULT_SPRINT_SETTINGS,
    });
  });

  test("custom settings must be valid", async () => {
    const handle = await load();
    const deps = makeDeps();
    const good = await handle(post({ action: "start", preset: "custom", settings: ONE }), deps);
    expect(good.status).toBe(200);
    expect(await good.json()).toMatchObject({ settings: ONE });
    expect(deps.startRun.mock.calls[0][0]).toMatchObject({ preset: "custom", settings: ONE });

    const bad = makeDeps();
    for (const settings of [undefined, null, { durationSec: 1, ops: ONE.ops }, { durationSec: 30, ops: {} }]) {
      await expectError(await handle(post({ action: "start", preset: "custom", settings }), bad), 400);
    }
    expect(bad.startRun).not.toHaveBeenCalled();
  });

  test("unknown presets, actions and broken JSON are 400", async () => {
    const handle = await load();
    const deps = makeDeps();
    for (const body of [{ action: "start", preset: "easy" }, { action: "nope" }, {}, [], "null", "{oops"]) {
      await expectError(await handle(post(body), deps), 400);
    }
    expect(deps.startRun).not.toHaveBeenCalled();
  });

  test("rate limit is 429, other failures leak nothing", async () => {
    const handle = await load();
    const limited = makeDeps();
    limited.startRun.mockRejectedValue(new Error("rate_limited"));
    await expectError(await handle(post({ action: "start", preset: "zetamac" }), limited), 429);

    const broken = makeDeps();
    broken.startRun.mockRejectedValue(new Error('relation "secret_table" does not exist'));
    const res = await handle(post({ action: "start", preset: "zetamac" }), broken);
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("secret_table");
  });
});

describe("submit", () => {
  test("score and answers come from the replay, a forged score is ignored", async () => {
    const handle = await load();
    const deps = makeDeps();
    const res = await handle(submit({ score: 9999, status: "verified", userId: OTHER, answers: [1, 2, 3] }), deps);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ score: 2, status: "verified", isPB: true });

    expect(deps.finishRun).toHaveBeenCalledTimes(1);
    const saved = deps.finishRun.mock.calls[0][0];
    expect(saved).toMatchObject({ userId: ME, runId: RUN, status: "verified", reason: null, score: 2 });
    expect(saved.answers).toEqual([
      { problem_index: 0, typed_value: "8", correct: true, t_ms: 2000, op: "add", display: "5 + 3" },
      { problem_index: 1, typed_value: "8", correct: true, t_ms: 4000, op: "add", display: "5 + 3" },
    ]);
    expect(saved.keylog).toEqual(KEYLOG.map(({ t, k }) => ({ t_ms: t, key: k })));
    expect(saved.clientMeta).toEqual({ tab_switches: 0, paste_attempts: 0, user_agent: "test-agent" });
  });

  test("another player's run and a missing run look the same: 404", async () => {
    const handle = await load();
    const bodies: string[] = [];
    for (const run of [{ user_id: OTHER }, null]) {
      const deps = makeDeps({ run });
      const res = await handle(submit(), deps);
      expect(res.status).toBe(404);
      bodies.push(await res.text());
      expect(deps.finishRun).not.toHaveBeenCalled();
    }
    expect(bodies[0]).toBe(bodies[1]);
  });

  test("a double submit is 409, also when two race", async () => {
    const handle = await load();
    for (const status of ["verified", "rejected", "expired"]) {
      const deps = makeDeps({ run: { status } });
      await expectError(await handle(submit(), deps), 409);
      expect(deps.finishRun).not.toHaveBeenCalled();
    }
    const racing = makeDeps();
    racing.finishRun.mockRejectedValue(new Error("run_not_pending"));
    await expectError(await handle(submit(), racing), 409);
  });

  test("keylog: 5000 entries are fine, 5001 are 413", async () => {
    const handle = await load();
    const log = (n: number) => Array.from({ length: n }, (_, t) => ({ t, k: "1" }));
    expect((await handle(submit({ keylog: log(5000) }), makeDeps())).status).toBe(200);
    const deps = makeDeps();
    await expectError(await handle(submit({ keylog: log(5001) }), deps), 413);
    expect(deps.finishRun).not.toHaveBeenCalled();
  });

  test.each<[string, Record<string, unknown>]>([
    ["runId", { runId: 5 }],
    ["runId not a uuid", { runId: "abc" }],
    ["missing keylog", { keylog: undefined }],
    ["text keylog", { keylog: "888" }],
    ["null event", { keylog: [null] }],
    ["text t", { keylog: [{ t: "1", k: "8" }] }],
    ["fractional t", { keylog: [{ t: 0.5, k: "8" }] }],
    ["letter k", { keylog: [{ t: 1, k: "x" }] }],
    ["two digit k", { keylog: [{ t: 1, k: "12" }] }],
    ["missing clientMeta", { clientMeta: undefined }],
    ["negative count", { clientMeta: { ...META, tabSwitches: -1 } }],
    ["fractional count", { clientMeta: { ...META, pasteAttempts: 0.5 } }],
    ["text count", { clientMeta: { ...META, pasteAttempts: "0" } }],
    ["number userAgent", { clientMeta: { ...META, userAgent: 7 } }],
  ])("malformed is 400: %s", async (_name, patch) => {
    const handle = await load();
    const deps = makeDeps();
    await expectError(await handle(submit(patch), deps), 400);
    expect(deps.finishRun).not.toHaveBeenCalled();
  });

  test("a long userAgent is cut to 512 characters, not refused", async () => {
    const handle = await load();
    const deps = makeDeps();
    const res = await handle(submit({ clientMeta: { ...META, userAgent: "x".repeat(600) } }), deps);
    expect(await res.json()).toMatchObject({ status: "verified", score: 2 });
    expect(deps.finishRun.mock.calls[0][0].clientMeta.user_agent).toBe("x".repeat(512));
  });

  test("the replay's own rejections are saved with their reason, and are never a PB", async () => {
    const handle = await load();
    const deps = makeDeps();
    const res = await handle(submit({ clientMeta: { ...META, pasteAttempts: 1 } }), deps);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ score: 2, status: "rejected", reason: "paste_attempt", isPB: false });
    expect(deps.finishRun.mock.calls[0][0]).toMatchObject({ status: "rejected", reason: "paste_attempt", score: 2 });
  });

  test("keys later than the server's elapsed time are rejected", async () => {
    const handle = await load();
    expect(await (await handle(submit(), makeDeps({ elapsedMs: 4000 }))).json()).toMatchObject({ status: "verified" });
    const deps = makeDeps({ elapsedMs: 3999 });
    const res = await handle(submit(), deps);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "rejected", reason: "keys_ahead_of_clock", isPB: false });
    expect(deps.finishRun.mock.calls[0][0]).toMatchObject({ status: "rejected", reason: "keys_ahead_of_clock" });
  });

  test("later than durationSec plus 30 s is rejected", async () => {
    const handle = await load();
    expect(await (await handle(submit(), makeDeps({ elapsedMs: 60_000 }))).json()).toMatchObject({ status: "verified" });
    const deps = makeDeps({ elapsedMs: 60_001 });
    const res = await handle(submit(), deps);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "rejected", reason: "submitted_late", isPB: false });
    expect(deps.finishRun.mock.calls[0][0]).toMatchObject({ status: "rejected", reason: "submitted_late" });
  });
});

describe("packaging", () => {
  test("deno.json shares src/lib and pins supabase-js", () => {
    const text = read("supabase/functions/sprint/deno.json");
    const { imports } = JSON.parse(text) as { imports: Record<string, string> };
    expect(imports["@/lib/"]).toBe("../../../src/lib/");
    const pinned = text + read("supabase/functions/sprint/index.ts");
    expect(pinned).toMatch(/npm:@supabase\/supabase-js@\d+\.\d+\.\d+/);
  });

  test("index.ts is the Deno adapter", () => {
    const code = read("supabase/functions/sprint/index.ts");
    for (const part of ["Deno.serve", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "OPTIONS", "handleSprint"]) {
      expect(code).toContain(part);
    }
    expect(code).toMatch(/auth\s*\.getUser\(/);
    expect(code).toMatch(/["']sprint_start["']/);
    expect(code).toMatch(/["']sprint_finish["']/);
  });

  test("verify_jwt is on and the README says how someone could still cheat", () => {
    expect(read("supabase/config.toml")).toMatch(/\[functions\.sprint\][^[]*verify_jwt\s*=\s*true/);
    expect(read("supabase/README.md")).toContain("How someone could still cheat");
  });
});
