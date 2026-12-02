import { describe, expect, test, vi } from "vitest";
import { DEFAULT_SPRINT_SETTINGS, type SprintSettings } from "@/lib/sprint";
import { MAX_KEYLOG_EVENTS, verifySprintRun, verifySprintRunWithAnswers } from "@/lib/sprint-verify";
import { handleSprint, type SprintDeps, type SprintRunRow } from "../supabase/functions/sprint/handler";

// The Sprint Edge Function's logic, with fake dependencies.

const ME = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const RUN = "33333333-3333-4333-8333-333333333333";
const STARTED = "2026-01-01T00:00:00.000Z";

/** Every answer is 8. */
const ONE: SprintSettings = { durationSec: 30, ops: { add: { aMin: 5, aMax: 5, bMin: 3, bMax: 3 } } };
const META = { tabSwitches: 0, pasteAttempts: 0, userAgent: "test-agent" };
const KEYLOG = [
  { t: 1000, k: "8" },
  { t: 4000, k: "8" },
];

function makeDeps({ elapsedMs = 35_000, ...patch }: Partial<SprintRunRow> & { elapsedMs?: number } = {}) {
  const run: SprintRunRow = {
    id: RUN,
    user_id: ME,
    seed: "seed-1",
    settings: ONE,
    status: "pending",
    started_at: STARTED,
    ...patch,
  };
  return {
    getUserId: vi.fn<SprintDeps["getUserId"]>(async (jwt) => (jwt === "good" ? ME : null)),
    startRun: vi.fn<SprintDeps["startRun"]>(async () => ({ runId: RUN, startedAt: STARTED })),
    loadRun: vi.fn<SprintDeps["loadRun"]>(async () => run),
    finishRun: vi.fn<SprintDeps["finishRun"]>(async () => ({ isPB: true })),
    now: () => Date.parse(STARTED) + elapsedMs,
    randomSeed: () => "server-seed",
  };
}

const post = (body: unknown, headers: Record<string, string> = { authorization: "Bearer good" }) =>
  new Request("http://localhost/sprint", {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const START = { action: "start", preset: "zetamac" };
const submission = (patch: object = {}) => ({
  action: "submit",
  runId: RUN,
  keylog: KEYLOG,
  clientMeta: META,
  ...patch,
});

async function call(body: unknown, deps = makeDeps(), headers?: Record<string, string>) {
  const res = await handleSprint(post(body, headers), deps);
  expect(res.headers.get("content-type")).toBe("application/json");
  return { status: res.status, body: await res.json() };
}
const error = (status: number, code: string) => ({ status, body: { error: code } });
const submit = (patch: object = {}, deps = makeDeps()) => call(submission(patch), deps);

describe("requests", () => {
  test("only POST", async () => {
    const deps = makeDeps();
    for (const method of ["GET", "PUT", "DELETE"]) {
      const res = await handleSprint(new Request("http://localhost/sprint", { method }), deps);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "bad_request" });
    }
    expect(deps.getUserId).not.toHaveBeenCalled();
  });

  test.each<[string, Record<string, string>]>([
    ["no header", {}],
    ["bad token", { authorization: "Bearer bad" }],
    ["no token", { authorization: "Bearer" }],
    ["other scheme", { authorization: "Basic good" }],
    ["two tokens", { authorization: "Bearer good good" }],
  ])("401: %s", async (_name, headers) => {
    const deps = makeDeps();
    for (const body of [{ ...START, userId: ME }, submission({ userId: ME })]) {
      expect(await call(body, deps, headers)).toEqual(error(401, "not_signed_in"));
    }
    expect(deps.startRun).not.toHaveBeenCalled();
    expect(deps.loadRun).not.toHaveBeenCalled();
  });

  test("auth comes before the body is read", async () => {
    const req = post("{oops", {});
    expect((await handleSprint(req, makeDeps())).status).toBe(401);
    expect(req.bodyUsed).toBe(false);
    expect(await call("x".repeat(600 * 1024), makeDeps(), {})).toEqual(error(401, "not_signed_in"));
  });

  test("512 KiB is fine, one byte more is 413", async () => {
    const bare = JSON.stringify({ ...START, pad: "" }).length;
    const sized = (bytes: number) => ({ ...START, pad: "x".repeat(bytes - bare) });
    expect((await call(sized(512 * 1024))).status).toBe(200);
    expect(await call(sized(512 * 1024 + 1))).toEqual(error(413, "payload_too_large"));
    // Two bytes each.
    expect(await call({ ...START, pad: "é".repeat(300 * 1024) })).toEqual(error(413, "payload_too_large"));
  });

  test("a large Content-Length is refused without reading the body", async () => {
    const req = post(START, { authorization: "Bearer good", "content-length": String(512 * 1024 + 1) });
    expect((await handleSprint(req, makeDeps())).status).toBe(413);
    expect(req.bodyUsed).toBe(false);
  });

  test.each([
    ["broken", "{oops"],
    ["empty", ""],
    ["null", "null"],
    ["array", "[]"],
    ["text", '"start"'],
    ["no action", "{}"],
    ["unknown action", '{"action":"finish"}'],
  ])("400: %s", async (_name, body) => {
    expect(await call(body)).toEqual(error(400, "bad_request"));
  });
});

describe("start", () => {
  test("zetamac ignores the body's settings, seed and user id", async () => {
    const deps = makeDeps();
    const settings = DEFAULT_SPRINT_SETTINGS;
    expect(await call({ ...START, settings: ONE, seed: "mine", userId: OTHER, user_id: OTHER }, deps)).toEqual({
      status: 200,
      body: { runId: RUN, seed: "server-seed", settings, startedAt: STARTED },
    });
    expect(deps.startRun.mock.calls).toEqual([[{ userId: ME, seed: "server-seed", preset: "zetamac", settings }]]);
  });

  test("custom keeps only known settings fields, and they must be valid", async () => {
    const deps = makeDeps();
    const good = await call({ action: "start", preset: "custom", settings: { ...ONE, extra: 1 } }, deps);
    expect(good.body.settings).toEqual(ONE);
    expect(deps.startRun.mock.calls[0][0]).toEqual({ userId: ME, seed: "server-seed", preset: "custom", settings: ONE });

    const bad = makeDeps();
    for (const settings of [undefined, null, [], { ...ONE, durationSec: 29 }, { ...ONE, ops: {} }]) {
      const res = await call({ action: "start", preset: "custom", settings }, bad);
      expect(res).toEqual(error(400, "invalid_settings"));
    }
    expect(bad.startRun).not.toHaveBeenCalled();
  });

  test("unknown presets", async () => {
    for (const preset of [undefined, null, "Zetamac", ["zetamac"]]) {
      expect(await call({ action: "start", preset })).toEqual(error(400, "bad_request"));
    }
  });
});

describe("submit", () => {
  test("saves the replay: a forged score, status, answers and user id change nothing", async () => {
    const deps = makeDeps();
    const forged = { score: 9999, status: "verified", answers: [1], userId: OTHER, user_id: OTHER };
    expect(await submit(forged, deps)).toEqual({ status: 200, body: { score: 2, status: "verified", isPB: true } });
    const answer = { typed_value: "8", correct: true, op: "add", display: "5 + 3" };
    expect(deps.finishRun).toHaveBeenCalledTimes(1);
    expect(deps.finishRun.mock.calls[0][0]).toEqual({
      userId: ME,
      runId: RUN,
      status: "verified",
      reason: null,
      score: 2,
      answers: [
        { ...answer, problem_index: 0, t_ms: 1000 },
        { ...answer, problem_index: 1, t_ms: 4000 },
      ],
      keylog: [
        { t_ms: 1000, key: "8" },
        { t_ms: 4000, key: "8" },
      ],
      clientMeta: { tab_switches: 0, paste_attempts: 0, user_agent: "test-agent" },
    });
  });

  test("isPB comes from finishRun, and is never true for a rejected run", async () => {
    const deps = makeDeps();
    deps.finishRun.mockResolvedValue({ isPB: false });
    expect((await submit({}, deps)).body.isPB).toBe(false);
    const res = await submit({ clientMeta: { ...META, tabSwitches: 3 } });
    expect(res.body).toEqual({ score: 2, status: "rejected", reason: "tab_switches", isPB: false });
  });

  test("another player's run looks like a missing one, even when it isn't pending", async () => {
    const missing = makeDeps();
    missing.loadRun.mockResolvedValue(null);
    for (const deps of [missing, makeDeps({ user_id: OTHER }), makeDeps({ user_id: OTHER, status: "verified" })]) {
      expect(await submit({ userId: OTHER, user_id: OTHER }, deps)).toEqual(error(404, "run_not_found"));
      expect(deps.finishRun).not.toHaveBeenCalled();
    }
  });

  test("double submit: the stored status, and the race finishRun catches", async () => {
    for (const status of ["verified", "rejected", "expired"]) {
      const deps = makeDeps({ status });
      expect(await submit({}, deps)).toEqual(error(409, "run_not_pending"));
      expect(deps.finishRun).not.toHaveBeenCalled();
    }
    const racing = makeDeps();
    racing.finishRun.mockRejectedValue(new Error("run_not_pending"));
    expect(await submit({}, racing)).toEqual(error(409, "run_not_pending"));
  });

  test("keylog size is checked after the run id, and before its entries and clientMeta", async () => {
    const keylog = Array<unknown>(MAX_KEYLOG_EVENTS + 1).fill(null);
    const deps = makeDeps();
    expect(await submit({ keylog, clientMeta: null }, deps)).toEqual(error(413, "keylog_too_large"));
    expect(await submit({ keylog, runId: "abc" }, deps)).toEqual(error(400, "bad_request"));
    expect(deps.loadRun).not.toHaveBeenCalled();
    const full = Array.from({ length: MAX_KEYLOG_EVENTS }, (_, t) => ({ t, k: "1" }));
    expect((await submit({ keylog: full })).status).toBe(200);
  });

  test.each<[string, object]>([
    ["number runId", { runId: 5 }],
    ["not a uuid", { runId: `${RUN}0` }],
    ["missing keylog", { keylog: undefined }],
    ["text keylog", { keylog: "888" }],
    ["array-like keylog", { keylog: { length: 0 } }],
    ["null event", { keylog: [null] }],
    ["array event", { keylog: [[1, "8"]] }],
    ["text t", { keylog: [{ t: "1", k: "8" }] }],
    ["null t", { keylog: [{ t: null, k: "8" }] }],
    ["fractional t", { keylog: [{ t: 0.5, k: "8" }] }],
    ["missing k", { keylog: [{ t: 1 }] }],
    ["number k", { keylog: [{ t: 1, k: 8 }] }],
    ["two digit k", { keylog: [{ t: 1, k: "12" }] }],
    ["newline k", { keylog: [{ t: 1, k: "8\n" }] }],
    ["missing clientMeta", { clientMeta: undefined }],
    ["array clientMeta", { clientMeta: [] }],
    ["negative count", { clientMeta: { ...META, tabSwitches: -1 } }],
    ["unsafe count", { clientMeta: { ...META, tabSwitches: 2 ** 53 } }],
    ["text count", { clientMeta: { ...META, pasteAttempts: "0" } }],
    ["number userAgent", { clientMeta: { ...META, userAgent: 7 } }],
  ])("400: %s", async (_name, patch) => {
    const deps = makeDeps();
    expect(await submit(patch, deps)).toEqual(error(400, "bad_request"));
    expect(deps.loadRun).not.toHaveBeenCalled();
  });

  test("a long userAgent is stored up to 512 characters", async () => {
    const deps = makeDeps();
    const res = await submit({ clientMeta: { ...META, userAgent: "x".repeat(513) } }, deps);
    expect(res.body.status).toBe("verified");
    expect(deps.finishRun.mock.calls[0][0].clientMeta.user_agent).toBe("x".repeat(512));
  });
});

describe("server time", () => {
  const at = async (elapsedMs: number, patch: object = {}) => (await submit(patch, makeDeps({ elapsedMs }))).body;
  const verified = { score: 2, status: "verified", isPB: true };
  const rejected = (reason: string) => ({ score: 2, status: "rejected", reason, isPB: false });

  test("the last key can't be later than the elapsed time", async () => {
    expect(await at(4000)).toEqual(verified);
    expect(await at(3999)).toEqual(rejected("keys_ahead_of_clock"));
    expect(await at(0, { keylog: [] })).toEqual({ ...verified, score: 0 });
    // Also a key in the grace window, which is never scored.
    const late = { keylog: [...KEYLOG, { t: 31_000, k: "8" }] };
    expect(await at(31_000, late)).toEqual(verified);
    expect(await at(30_999, late)).toEqual(rejected("keys_ahead_of_clock"));
  });

  test("30 seconds after the run is the limit", async () => {
    expect(await at(60_000)).toEqual(verified);
    expect(await at(60_001)).toEqual(rejected("submitted_late"));
  });

  test("the rejected run is saved with its reason, score and answers", async () => {
    const deps = makeDeps({ elapsedMs: 60_001 });
    await submit({}, deps);
    const saved = deps.finishRun.mock.calls[0][0];
    expect(saved).toMatchObject({ status: "rejected", reason: "submitted_late", score: 2 });
    expect(saved.answers).toHaveLength(2);
  });

  test("the replay's rejection wins", async () => {
    const pasted = { clientMeta: { ...META, pasteAttempts: 1 } };
    expect(await at(0, pasted)).toEqual(rejected("paste_attempt"));
    expect(await at(99_999, pasted)).toEqual(rejected("paste_attempt"));
  });

  test("an unreadable started_at is a 500", async () => {
    const deps = makeDeps({ started_at: "soon" });
    expect(await submit({}, deps)).toEqual(error(500, "internal"));
    expect(deps.finishRun).not.toHaveBeenCalled();
  });
});

describe("failures", () => {
  test.each([
    ["rate_limited", 429, "rate_limited"],
    ["run_not_pending", 409, "run_not_pending"],
    ["run_not_found", 404, "run_not_found"],
    ["no_profile", 500, "internal"],
    ["rate_limited: secret", 500, "internal"],
    ['relation "secret" does not exist', 500, "internal"],
  ])("a thrown %s", async (message, status, code) => {
    for (const name of ["getUserId", "startRun", "loadRun", "finishRun"] as const) {
      const deps = makeDeps();
      deps[name].mockRejectedValue(new Error(message));
      expect(await call(name === "startRun" ? START : submission(), deps)).toEqual(error(status, code));
    }
  });

  test("a thrown non-error, and bad stored settings", async () => {
    const deps = makeDeps();
    deps.startRun.mockRejectedValue("secret");
    expect(await call(START, deps)).toEqual(error(500, "internal"));
    expect(await submit({}, makeDeps({ settings: { durationSec: 30, ops: {} } }))).toEqual(error(500, "internal"));
  });
});

describe("verifySprintRunWithAnswers", () => {
  const run = (keylog: unknown, clientMeta: object = META) => {
    const input = { seed: "unit", settings: ONE, keylog, clientMeta };
    const out = verifySprintRunWithAnswers(input);
    expect(out.result).toEqual(verifySprintRun(input));
    expect(out.answers).toHaveLength(out.result.score);
    return out;
  };

  test("answers carry the problem and the absolute time", () => {
    const { answers } = run([{ t: 500, k: "9" }, { t: 900, k: "Backspace" }, ...KEYLOG, { t: 30_000, k: "8" }]);
    const problem = { op: "add", a: 5, b: 3, answer: 8, display: "5 + 3" };
    expect(answers).toEqual([
      { problem: { ...problem, index: 0 }, tMs: 1000 },
      { problem: { ...problem, index: 1 }, tMs: 4000 },
    ]);
  });

  test("a rejection after the replay keeps its answers, one before it has none", () => {
    expect(run(KEYLOG, { ...META, pasteAttempts: 1 }).answers).toHaveLength(2);
    expect(run(Array.from({ length: 10 }, (_, t) => ({ t, k: "8" }))).answers).toHaveLength(10);
    expect(run([...KEYLOG, { t: 1, k: "8" }]).answers).toEqual([]);
    expect(run([{ t: -1, k: "8" }]).answers).toEqual([]);
    expect(run(new Array(MAX_KEYLOG_EVENTS + 1)).answers).toEqual([]);
    expect(run([]).answers).toEqual([]);
  });
});
