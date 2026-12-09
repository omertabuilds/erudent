import { describe, expect, test } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { scoreRun, UnavailableJudge, type JudgeJob } from "@/lib/code/judge";
import { leader, algoDuelError } from "@/lib/code/algo-duel";
import { LocalDevJudge } from "../../scripts/code/local-judge";
import { isLocalUrl } from "../../scripts/code/dev-judge-worker";

// The judge contract (T-67): verdicts are computed outside the sandbox, the default judge refuses,
// the local dev judge only runs when explicitly allowed, and nothing in the app can run code.

const job = (source: string, over: Partial<JudgeJob> = {}): JudgeJob => ({
  submission_id: "s1",
  duel_id: "d1",
  language: "python",
  source,
  entrypoint: "solve",
  compare: { kind: "exact" },
  time_limit_ms: 2000,
  memory_limit_mb: 256,
  tests: [
    { ordinal: 2, args: [[]], expected: 0 },
    { ordinal: 3, args: [[5, 5]], expected: 10 },
    { ordinal: 4, args: [[1, -1, 7]], expected: 7 },
  ],
  ...over,
});

describe("scoreRun", () => {
  test("compares outputs itself and counts passes", () => {
    const out = scoreRun(
      job(""),
      {
        status: "ok",
        tests: [
          { ordinal: 2, status: "ok", output: 0, ms: 1 },
          { ordinal: 3, status: "ok", output: 11, ms: 1 },
          { ordinal: 4, status: "timeout" },
        ],
      },
      "t",
    );
    expect(out).toMatchObject({ status: "judged", passed: 1, total: 3 });
    expect(out.meta.verdicts).toEqual(["pass", "wrong", "timeout"]);
  });

  test("missing results are errors and slow results are timeouts", () => {
    const out = scoreRun(job(""), { status: "ok", tests: [{ ordinal: 2, status: "ok", output: 0, ms: 5000 }] }, "t");
    expect(out.meta.verdicts).toEqual(["timeout", "error", "error"]);
    expect(out.passed).toBe(0);
  });

  test("a compile error scores 0; a judge failure doesn't count at all", () => {
    expect(scoreRun(job(""), { status: "compile_error", error: "SyntaxError" }, "t")).toMatchObject({ status: "judged", passed: 0 });
    expect(scoreRun(job(""), { status: "unavailable", error: "x" }, "t")).toMatchObject({ status: "error" });
  });
});

test("the default judge refuses to run anything", async () => {
  expect(await new UnavailableJudge().run()).toMatchObject({ status: "unavailable" });
});

test("leader: tests passed, then the earlier best submission", () => {
  expect(leader({ tests_passed: 3, best_ms: 900 }, { tests_passed: 2, best_ms: 10 })).toBe("a");
  expect(leader({ tests_passed: 2, best_ms: 900 }, { tests_passed: 2, best_ms: 10 })).toBe("b");
  expect(leader({ tests_passed: 0, best_ms: null }, { tests_passed: 0, best_ms: null })).toBe("tie");
  expect(algoDuelError(new Error("algo_duel_disabled"))).toMatch(/aren't open/);
});

describe("the local dev judge", () => {
  test("is off unless ERUDENT_LOCAL_JUDGE=1, and never in production", async () => {
    expect(LocalDevJudge.allowed({})).toBe(false);
    expect(LocalDevJudge.allowed({ ERUDENT_LOCAL_JUDGE: "1", NODE_ENV: "production" })).toBe(false);
    expect(LocalDevJudge.allowed({ ERUDENT_LOCAL_JUDGE: "1", NODE_ENV: "development" })).toBe(true);
    expect(await new LocalDevJudge({}).run(job("def solve(a): return sum(a)"))).toMatchObject({ status: "unavailable" });
  });

  const hasPython = (() => {
    try {
      execFileSync("python3", ["--version"]);
      return true;
    } catch {
      return false;
    }
  })();
  const judge = new LocalDevJudge({ ERUDENT_LOCAL_JUDGE: "1", NODE_ENV: "test" });
  const judgeIt = async (j: JudgeJob) => scoreRun(j, await judge.run(j), judge.name);

  test.skipIf(!hasPython)("judges a correct, a wrong and a broken solution", async () => {
    expect((await judgeIt(job("def solve(a):\n    return sum(a)\n"))).passed).toBe(3);
    expect((await judgeIt(job("def solve(a):\n    return max(a, default=0)\n"))).meta.verdicts).toEqual(["pass", "wrong", "pass"]);
    const broken = await judgeIt(job("def solve(a)\n    return 1\n"));
    expect(broken).toMatchObject({ status: "judged", passed: 0 });
    expect(broken.meta.error).toMatch(/SyntaxError/);
    const crash = await judgeIt(job("def solve(a):\n    return a[0]\n"));
    expect(crash.meta.verdicts).toEqual(["error", "wrong", "wrong"]);
  });

  test.skipIf(!hasPython)("printing doesn't break the protocol, an infinite loop times out", async () => {
    expect((await judgeIt(job("def solve(a):\n    print('hi')\n    return sum(a)\n"))).passed).toBe(3);
    const loop = await judgeIt(job("def solve(a):\n    while True:\n        pass\n", { time_limit_ms: 200 }));
    expect(loop.meta.verdicts).toEqual(["timeout", "timeout", "timeout"]);
  }, 30_000);
});

test("the dev worker only talks to a local Supabase", () => {
  expect(isLocalUrl("http://127.0.0.1:54321")).toBe(true);
  expect(isLocalUrl("http://localhost:54321")).toBe(true);
  expect(isLocalUrl("https://abcd.supabase.co")).toBe(false);
  expect(isLocalUrl("http://localhost.evil.com")).toBe(false);
  expect(isLocalUrl(undefined)).toBe(false);
});

test("nothing in the app can run code: no child_process, no local judge under src/", () => {
  const files: string[] = [];
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|tsx|js|mjs)$/.test(f)) files.push(p);
    }
  };
  walk(join(__dirname, "../../src"));
  const importsRunner = /(from\s+|import\(\s*|require\(\s*)["'][^"']*(child_process|scripts\/code|local-judge|python)["']/;
  const offenders = files.filter((f) => importsRunner.test(readFileSync(f, "utf8")));
  expect(offenders).toEqual([]);
});
