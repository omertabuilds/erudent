/**
 * Runs every reference solution in a code-problem file against its tests with local python3.
 *
 *   npm run validate-code                      # supabase/code-problems/practice-v0.json
 *   npm run validate-code -- --file <path>     # any other code-problem file
 *
 * Only our own reference solutions run here, locally. Untrusted user code never runs
 * through this script, nor on the Next.js server, Vercel or Supabase.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { checkCodeProblemSet, type CodeProblem } from "../src/lib/code-problem";

const DEFAULT_FILE = "supabase/code-problems/practice-v0.json";
const MAX_REASON = 300;

// Embedded Python harness: reads {code, function_name, tests} on stdin, prints one JSON line.
const HARNESS = `
import io, json, math, signal, sys

_out = sys.stdout
sys.stdout = io.StringIO()

def _eq(a, b):
    if isinstance(a, bool) or isinstance(b, bool):
        return isinstance(a, bool) and isinstance(b, bool) and a == b
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        if isinstance(a, float) or isinstance(b, float):
            return math.isclose(a, b, rel_tol=1e-9, abs_tol=1e-9)
        return a == b
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(_eq(x, y) for x, y in zip(a, b))
    if isinstance(a, dict) and isinstance(b, dict):
        return set(a.keys()) == set(b.keys()) and all(_eq(a[k], b[k]) for k in a)
    if a is None or b is None:
        return a is None and b is None
    if isinstance(a, str) and isinstance(b, str):
        return a == b
    return False

class _Timeout(Exception):
    pass

def _on_alarm(signum, frame):
    raise _Timeout("timed out after 2s")

signal.signal(signal.SIGALRM, _on_alarm)

def _emit(obj):
    _out.write(json.dumps(obj) + "\\n")
    _out.flush()

data = json.loads(sys.stdin.read())
ns = {"__name__": "__solution__"}
try:
    exec(compile(data["code"], "<reference>", "exec"), ns)
    fn = ns[data["function_name"]]
    if not callable(fn):
        raise TypeError(data["function_name"] + " is not callable")
except BaseException as e:
    _emit({"load_error": type(e).__name__ + ": " + str(e)})
    sys.exit(0)

results = []
for i, t in enumerate(data["tests"]):
    try:
        signal.alarm(2)
        try:
            got = fn(*t["args"])
        finally:
            signal.alarm(0)
        try:
            got = json.loads(json.dumps(got, allow_nan=False))
        except (TypeError, ValueError) as e:
            results.append({"i": i, "ok": False, "reason": "result is not JSON: " + str(e)})
            continue
        if _eq(got, t["expected"]):
            results.append({"i": i, "ok": True})
        else:
            results.append({"i": i, "ok": False,
                            "reason": "expected " + json.dumps(t["expected"]) + ", got " + json.dumps(got)})
    except BaseException as e:
        signal.alarm(0)
        results.append({"i": i, "ok": False, "reason": type(e).__name__ + ": " + str(e)})

_emit({"results": results})
`;

type TestResult = { i: number; ok: boolean; reason?: string };
type HarnessOutput = { results?: TestResult[]; load_error?: string };

function parseFileArg(): string {
  const i = process.argv.indexOf("--file");
  if (i === -1) return DEFAULT_FILE;
  const v = process.argv[i + 1];
  if (!v) {
    console.error("--file needs a path");
    process.exit(1);
  }
  return v;
}

const truncate = (s: string) => (s.length > MAX_REASON ? `${s.slice(0, MAX_REASON)}…` : s);

/** Returns null on pass, else a failure description. */
function runProblem(p: CodeProblem): string | null {
  const res = spawnSync("python3", ["-I", "-c", HARNESS], {
    input: JSON.stringify({ code: p.reference_solution, function_name: p.function_name, tests: p.tests }),
    encoding: "utf8",
    timeout: 2000 * p.tests.length + 2000,
    maxBuffer: 1024 * 1024,
  });
  if (res.error) {
    if ((res.error as NodeJS.ErrnoException).code === "ENOENT") {
      console.error("python3 not found. Install Python 3 and make sure python3 is on your PATH.");
      process.exit(1);
    }
    if ((res.error as NodeJS.ErrnoException).code === "ETIMEDOUT") return "timed out";
    return truncate(`could not run python3: ${res.error.message}`);
  }
  if (res.signal) return `python3 killed by ${res.signal}`;
  if (res.status !== 0) return truncate(`python3 exited ${res.status}: ${(res.stderr ?? "").trim()}`);

  const lines = (res.stdout ?? "").trim().split("\n");
  let out: HarnessOutput;
  try {
    out = JSON.parse(lines[lines.length - 1] ?? "") as HarnessOutput;
  } catch {
    return truncate(`unparsable harness output: ${res.stdout ?? ""}`);
  }
  if (out.load_error) return truncate(`reference solution failed to load: ${out.load_error}`);
  if (!Array.isArray(out.results) || out.results.length !== p.tests.length) {
    return "harness returned the wrong number of results";
  }
  const failed = out.results.filter((r) => !r.ok);
  if (failed.length === 0) return null;
  return failed.map((r) => `test ${r.i}: ${truncate(r.reason ?? "failed")}`).join("; ");
}

function main() {
  const file = resolve(parseFileArg());
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    console.error(`Could not read ${file}: ${(e as Error).message}`);
    process.exit(1);
  }

  const check = checkCodeProblemSet(data);
  if (!check.ok) {
    console.error(`${file} has format errors:`);
    for (const e of check.errors) console.error(`  - ${e}`);
    process.exit(1);
  }

  const problems = data as CodeProblem[];
  let passed = 0;
  for (const p of problems) {
    const failure = runProblem(p);
    if (failure === null) {
      passed++;
      console.log(`PASS ${p.id}`);
    } else {
      console.log(`FAIL ${p.id}: ${failure}`);
    }
  }
  console.log(`${passed}/${problems.length} problems passed`);
  process.exit(passed === problems.length ? 0 : 1);
}

main();
