import { outputsMatch, type Compare, type Json } from "@/lib/code/problem-format";

/**
 * The judge contract (T-67). Untrusted player code NEVER runs on the Next.js server, in Vercel
 * functions or in Supabase. It runs in the judge sandbox (T-59, not built yet): an isolated VM
 * runner with CPU / memory / time limits and no network.
 *
 * Flow: submit_code stores a submission as 'queued' → a judge worker (holding the service_role key)
 * claims jobs with code_judge_claim → hands each to a JudgeClient → scores the raw outputs with
 * scoreRun (trusted code, outside the sandbox) → code_judge_record.
 *
 * Implementations:
 *   UnavailableJudge                  the default: refuses everything. Production until T-59 lands.
 *   LocalDevJudge (scripts/code/)     plain python3 on your own machine, for local development
 *                                     only. Not a sandbox. Nothing under src/ may import it.
 *   (T-59) SandboxJudge               Piston / Judge0 / Firecracker on a separate VM.
 */

/** One job, as code_judge_claim returns it. */
export type JudgeJob = {
  submission_id: string;
  duel_id: string;
  language: "python";
  source: string;
  entrypoint: string;
  compare: Compare;
  time_limit_ms: number;
  memory_limit_mb: number;
  tests: { ordinal: number; args: Json[]; expected: Json }[];
};

/** What the sandbox reports per test: the raw return value, never a verdict. Comparing is ours. */
export type RawTestResult =
  | { ordinal: number; status: "ok"; output: Json; ms: number }
  | { ordinal: number; status: "error"; error: string }
  | { ordinal: number; status: "timeout" };

export type RawRun =
  | { status: "ok"; tests: RawTestResult[] }
  /** The code didn't load: syntax error, missing entrypoint. Counts as 0 tests passed. */
  | { status: "compile_error"; error: string }
  /** The judge itself failed (no sandbox, crashed). The submission doesn't count. */
  | { status: "unavailable" | "internal_error"; error: string };

export interface JudgeClient {
  readonly name: string;
  run(job: JudgeJob): Promise<RawRun>;
}

export type Verdict = "pass" | "wrong" | "error" | "timeout";

/** What code_judge_record gets. */
export type JudgeOutcome = {
  status: "judged" | "error";
  passed: number;
  total: number;
  meta: { judge: string; verdicts?: Verdict[]; error?: string; ms?: number };
};

/**
 * Turns raw outputs into a score. Runs outside the sandbox, so a submission can't fake its verdicts.
 * A test the sandbox didn't report counts as an error. Time over the limit counts as a timeout.
 */
export function scoreRun(job: JudgeJob, run: RawRun, judge: string): JudgeOutcome {
  const total = job.tests.length;
  if (run.status !== "ok") {
    if (run.status === "compile_error") {
      return { status: "judged", passed: 0, total, meta: { judge, error: run.error, verdicts: job.tests.map(() => "error") } };
    }
    return { status: "error", passed: 0, total, meta: { judge, error: run.error } };
  }
  const byOrdinal = new Map<number, RawTestResult>(run.tests.map((t) => [t.ordinal, t]));
  let ms = 0;
  const verdicts: Verdict[] = job.tests.map((t) => {
    const r = byOrdinal.get(t.ordinal);
    if (!r || r.status === "error") return "error";
    if (r.status === "timeout") return "timeout";
    ms = Math.max(ms, r.ms);
    if (r.ms > job.time_limit_ms) return "timeout";
    return outputsMatch(job.compare, r.output, t.expected) ? "pass" : "wrong";
  });
  return { status: "judged", passed: verdicts.filter((v) => v === "pass").length, total, meta: { judge, verdicts, ms } };
}

/** The default judge: there's no sandbox yet, so nothing gets judged. */
export class UnavailableJudge implements JudgeClient {
  readonly name = "unavailable";
  async run(): Promise<RawRun> {
    return { status: "unavailable", error: "no judge sandbox configured (T-59)" };
  }
}
