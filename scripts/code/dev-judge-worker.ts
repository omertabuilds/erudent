/**
 * Local Algo Duel judge worker. LOCAL SUPABASE ONLY (supabase start), never a hosted project.
 *
 *   ERUDENT_LOCAL_JUDGE=1 npx tsx --env-file=.env.local scripts/code/dev-judge-worker.ts
 *
 * Polls code_judge_claim, runs each submission with LocalDevJudge (plain python3: not a sandbox),
 * scores it with scoreRun and reports back with code_judge_record. Needs NEXT_PUBLIC_SUPABASE_URL
 * pointing at localhost and the LOCAL service_role key from `supabase status`.
 *
 * In production this whole loop belongs to the judge service on its own VM (T-59).
 */
import { createClient } from "@supabase/supabase-js";
import { scoreRun, type JudgeJob } from "../../src/lib/code/judge";
import { LocalDevJudge } from "./local-judge";

export function isLocalUrl(url: string | undefined) {
  if (!url) return false;
  try {
    const host = new URL(url).hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!isLocalUrl(url)) throw new Error("refusing to run: NEXT_PUBLIC_SUPABASE_URL must be a local Supabase (localhost)");
  if (!key) throw new Error("SUPABASE_SERVICE_ROLE_KEY (the local one, from `supabase status`) is required");
  if (!LocalDevJudge.allowed()) throw new Error("set ERUDENT_LOCAL_JUDGE=1 to run code with the local dev judge");

  const sb = createClient(url!, key, { auth: { persistSession: false } });
  const judge = new LocalDevJudge();
  console.log("local dev judge: waiting for submissions (Ctrl+C to stop)");

  for (;;) {
    const { data, error } = await sb.rpc("code_judge_claim", { p_limit: 5 });
    if (error) throw error;
    for (const job of (data ?? []) as JudgeJob[]) {
      const outcome = scoreRun(job, await judge.run(job), judge.name);
      const { error: e } = await sb.rpc("code_judge_record", {
        p_submission: job.submission_id,
        p_status: outcome.status,
        p_passed: outcome.passed,
        p_total: outcome.total,
        p_meta: outcome.meta,
      });
      console.log(`${job.submission_id}: ${outcome.status} ${outcome.passed}/${outcome.total}${e ? ` (record failed: ${e.message})` : ""}`);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
}

if (typeof require !== "undefined" && require.main === module) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
