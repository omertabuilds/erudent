import { spawn } from "node:child_process";
import { join } from "node:path";

/**
 * Talks to scripts/code/run_python.py. Local only: the validator runs our own reference code with it,
 * and the local dev judge runs your own code on your own machine. NOT a sandbox (see run_python.py).
 */

export const RUNNER = join(__dirname, "run_python.py");
export const PYTHON = process.env.PYTHON ?? "python3";

export type RunResult = { ok: true; value: unknown; ms: number } | { ok: false; error: string };
export type RunReply =
  | { status: "ok"; results: RunResult[] }
  | { status: "load_error"; error: string }
  | { status: "timeout" }
  | { status: "crash"; error: string };

export type GenReply =
  | { status: "ok"; results: ({ ok: true; value: unknown[] } | { ok: false; error: string })[] }
  | { status: "load_error"; error: string }
  | { status: "timeout" }
  | { status: "crash"; error: string };

function call<T>(payload: unknown, timeoutMs: number): Promise<T | { status: "timeout" } | { status: "crash"; error: string }> {
  return new Promise((resolve) => {
    // -I: isolated mode, so nothing next to the problem files (or in the cwd) shadows the stdlib.
    // -B: no __pycache__ folders next to the problems.
    const child = spawn(PYTHON, ["-I", "-B", RUNNER], { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.stdout.setEncoding("utf8").on("data", (d: string) => (out += d));
    child.stderr.setEncoding("utf8").on("data", (d: string) => (err = (err + d).slice(-4000)));
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ status: "crash", error: String(e) });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) return resolve({ status: "timeout" });
      try {
        resolve(JSON.parse(out) as T);
      } catch {
        resolve({ status: "crash", error: `exit ${code}: ${err.trim().split("\n").slice(-3).join(" | ")}` });
      }
    });
    child.stdin.on("error", () => {}); // child died before reading: reported on close
    child.stdin.end(JSON.stringify(payload));
  });
}

/** Call `entrypoint` in `file` once per case. The whole batch gets `timeoutMs`. */
export function runCases(file: string, entrypoint: string, cases: { args: unknown[] }[], timeoutMs: number) {
  return call<RunReply>({ op: "run", file, entrypoint, cases }, timeoutMs) as Promise<RunReply>;
}

/** generate(rng, size) from a gen.py, once per (seed, size). */
export function generateCases(file: string, items: { seed: number; size: string }[], timeoutMs: number) {
  return call<GenReply>({ op: "generate", file, items }, timeoutMs) as Promise<GenReply>;
}
