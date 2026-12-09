import type { SupabaseClient } from "@supabase/supabase-js";
import { isDisciplineEnabled } from "@/lib/disciplines";
import type { Json } from "@/lib/code/problem-format";

/**
 * Algo Duel (T-67): typed wrappers for the database functions in *_algo_duel.sql.
 *
 * Two switches, both off by default:
 *   NEXT_PUBLIC_FEATURE_CODE=1                  shows the code discipline in the app
 *   private.settings('algo_duel') = true        lets the database queue and accept submissions
 */

export const ALGO_DUEL_MINUTES = 20;

export const algoDuelVisible = () => isDisciplineEnabled("code");

export type CodeSubmission = {
  id: string;
  status: "queued" | "running" | "judged" | "error";
  tests_passed: number | null;
  tests_total: number | null;
  ms_from_start: number;
};

export type CodeDuelState = {
  id: string;
  mode: "ranked";
  status: "active" | "finished" | "void";
  server_now: string;
  started_at: string;
  ends_at: string;
  tests_total: number;
  /** null during the countdown. Examples are the public tests; hidden tests never reach the browser. */
  problem: {
    title: string;
    difficulty: "easy" | "medium" | "hard";
    statement: string;
    constraints: string[];
    language: "python";
    entrypoint: string;
    params: { name: string; type: string }[];
    starter_code: string;
    examples: { args: Json[]; expected: Json; explanation: string | null }[];
  } | null;
  me: {
    user_id: string;
    username: string;
    elo_before: number;
    elo_after: number | null;
    tests_passed: number;
    best_ms: number | null;
    result: "win" | "loss" | "draw" | null;
    submissions: CodeSubmission[];
  };
  opponent: {
    username: string;
    elo_before: number;
    elo_after: number | null;
    tests_passed: number;
    best_ms: number | null;
    submissions: number;
    result: "win" | "loss" | "draw" | null;
  };
};

export type SubmitCodeResult = {
  status: "queued" | "busy" | "too_many" | "invalid_source" | "time_up" | "not_started" | "duel_over";
  submission_id?: string;
};

async function call<T>(sb: SupabaseClient, fn: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await sb.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
}

export const algoDuelApi = {
  /** A duel id once paired (or the duel you're already in), null while waiting. Poll every ~2 s. */
  joinQueue: (sb: SupabaseClient) => call<string | null>(sb, "join_code_queue"),
  leaveQueue: (sb: SupabaseClient) => call<void>(sb, "leave_code_queue"),
  get: (sb: SupabaseClient, duelId: string) => call<CodeDuelState>(sb, "get_code_duel", { p_duel: duelId }),
  submit: (sb: SupabaseClient, duelId: string, source: string) =>
    call<SubmitCodeResult>(sb, "submit_code", { p_duel: duelId, p_source: source }),
  /** Call when the clock hits zero. Returns the duel's status: still "active" while judging finishes. */
  finish: (sb: SupabaseClient, duelId: string) => call<CodeDuelState["status"]>(sb, "finish_code_duel", { p_duel: duelId }),
};

/** Who's ahead, by the duel's rule: more tests passed, then the earlier best submission. */
export function leader(a: { tests_passed: number; best_ms: number | null }, b: { tests_passed: number; best_ms: number | null }) {
  if (a.tests_passed !== b.tests_passed) return a.tests_passed > b.tests_passed ? "a" : "b";
  if (a.tests_passed === 0 || a.best_ms === b.best_ms || a.best_ms === null || b.best_ms === null) return "tie";
  return a.best_ms < b.best_ms ? "a" : "b";
}

const MESSAGES: Record<string, string> = {
  algo_duel_disabled: "Algo Duels aren't open yet.",
  no_code_problems: "No ranked code problems are ready yet.",
  not_in_duel: "You're not in this duel.",
  no_access: "You don't have access yet.",
};

export const algoDuelError = (e: unknown) => {
  const msg = e instanceof Error ? e.message : String(e);
  const key = Object.keys(MESSAGES).find((k) => msg.includes(k));
  return key ? MESSAGES[key] : "Something went wrong. Try again.";
};
