import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JudgeClient, JudgeJob, RawRun } from "../../src/lib/code/judge";
import { runCases } from "./python";

/**
 * LOCAL DEVELOPMENT ONLY. Runs submitted Python with plain python3 on this machine: no isolation,
 * no memory limit, full file and network access. It exists so you can play an Algo Duel against
 * yourself on a local Supabase. Never point it at a real project or run it on a server.
 *
 * Refuses to run unless ERUDENT_LOCAL_JUDGE=1 and NODE_ENV isn't "production".
 * The real judge is the sandbox (T-59).
 */
type Env = Record<string, string | undefined>;

export class LocalDevJudge implements JudgeClient {
  readonly name = "local-dev";

  constructor(private env: Env = process.env) {}

  static allowed(env: Env = process.env) {
    return env.ERUDENT_LOCAL_JUDGE === "1" && env.NODE_ENV !== "production";
  }

  async run(job: JudgeJob): Promise<RawRun> {
    if (!LocalDevJudge.allowed(this.env)) {
      return { status: "unavailable", error: "local dev judge is off (set ERUDENT_LOCAL_JUDGE=1, never in production)" };
    }
    if (job.language !== "python") return { status: "internal_error", error: `unsupported language ${job.language}` };

    const dir = mkdtempSync(join(tmpdir(), "erudent-judge-"));
    try {
      const file = join(dir, "submission.py");
      writeFileSync(file, job.source);
      const reply = await runCases(
        file,
        job.entrypoint,
        job.tests.map((t) => ({ args: t.args })),
        5_000 + job.tests.length * job.time_limit_ms * 2,
      );
      if (reply.status === "load_error") return { status: "compile_error", error: reply.error };
      if (reply.status === "timeout") {
        return { status: "ok", tests: job.tests.map((t) => ({ ordinal: t.ordinal, status: "timeout" as const })) };
      }
      if (reply.status === "crash") return { status: "internal_error", error: reply.error };
      return {
        status: "ok",
        tests: reply.results.map((r, i) =>
          r.ok
            ? { ordinal: job.tests[i].ordinal, status: "ok" as const, output: r.value as never, ms: r.ms }
            : { ordinal: job.tests[i].ordinal, status: "error" as const, error: r.error },
        ),
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}
