/**
 * Validates algo problems in content/code/algo (T-66, the local half of T-61).
 *
 *   npm run validate-code                 every problem
 *   npm run validate-code -- two-sum-ish  just these slugs
 *   npm run validate-code -- --json       machine-readable report
 *   npm run validate-code -- --bundle out/ also write each problem's resolved suite (what an importer loads)
 *
 * Per problem:
 *   spec        problem.json has the right shape and the minimum suite (examples, edge, random, max)
 *   files       statement.md, reference.py, brute.py, gen.py exist
 *   reference   the reference solution passes every example and literal test
 *   brute       brute.py agrees with every example and literal test (catches a wrong expected value)
 *   generator   gen.py is deterministic: the same seed gives the same input twice
 *   stable      the reference gives the same output twice on every generated test (no flaky tests)
 *   time        the reference finishes every test, max-size included, within the time limit
 *   cross-check reference == brute on N fresh random inputs
 *   wrong       every planted wrong/*.py fails at least one test
 *
 * Runs Python locally (python3). Our own files only: this is not the judge sandbox.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  checkSpec,
  outputsMatch,
  starterCode,
  type AlgoProblemSpec,
  type JudgeTest,
  type Json,
} from "../../src/lib/code/problem-format";
import { generateCases, runCases, type RunReply } from "./python";

export const ALGO_DIR = resolve(__dirname, "../../content/code/algo");

export type Check = { name: string; ok: boolean; detail?: string };
export type Report = { slug: string; ok: boolean; checks: Check[]; suite?: JudgeTest[]; spec?: AlgoProblemSpec };

const CROSS_CHECK_SEED = 100_000;
/** Generous wall clock per batch: process start-up + JSON of max-size inputs, on top of the per-test limit. */
const batchTimeout = (spec: AlgoProblemSpec, n: number) => 15_000 + n * spec.limits.timeMs * 2;

export async function validateProblem(dir: string): Promise<Report> {
  const folder = dir.split(/[\\/]/).pop()!;
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, detail?: string) => checks.push({ name, ok, ...(detail ? { detail } : {}) });
  const done = (extra: Partial<Report> = {}): Report => ({ slug: folder, ok: checks.every((c) => c.ok), checks, ...extra });

  let spec: AlgoProblemSpec;
  try {
    spec = JSON.parse(readFileSync(join(dir, "problem.json"), "utf8"));
  } catch (e) {
    add("spec", false, `problem.json: ${(e as Error).message}`);
    return done();
  }
  const specErrors = checkSpec(spec, folder);
  add("spec", specErrors.length === 0, specErrors.join("; ") || undefined);

  const files = ["statement.md", "reference.py", "brute.py", "gen.py"];
  const missing = files.filter((f) => !existsSync(join(dir, f)));
  add("files", missing.length === 0, missing.length ? `missing ${missing.join(", ")}` : undefined);
  if (specErrors.length || missing.length) return done({ spec });

  const ref = join(dir, "reference.py");
  const brute = join(dir, "brute.py");
  const gen = join(dir, "gen.py");
  const ep = spec.entrypoint;
  const cmp = spec.compare;

  // Literal tests: examples (public) + hand-written edge/random/max (hidden).
  const literal = [
    ...spec.examples.map((e, i) => ({ name: `example ${i + 1}`, args: e.args, expected: e.expected })),
    ...spec.tests.map((t) => ({ name: t.name, args: t.args, expected: t.expected })),
  ];

  const refLit = await runCases(ref, ep, literal, batchTimeout(spec, literal.length));
  add("reference", ...mismatches(refLit, literal, cmp, "reference"));
  const bruteLit = await runCases(brute, ep, literal, batchTimeout(spec, literal.length));
  add("brute", ...mismatches(bruteLit, literal, cmp, "brute"));

  // Generated tests: inputs from gen.py, twice, to prove determinism.
  const items = spec.generated.map((g) => ({ seed: g.seed, size: g.size }));
  const g1 = await generateCases(gen, items, 60_000);
  const g2 = await generateCases(gen, items, 60_000);
  if (g1.status !== "ok" || g2.status !== "ok") {
    add("generator", false, describeFailure(g1.status !== "ok" ? g1 : g2));
    return done({ spec });
  }
  const genErr = g1.results.findIndex((r) => !r.ok);
  if (genErr >= 0) {
    const r = g1.results[genErr] as { error: string };
    add("generator", false, `generated ${genErr + 1}: ${r.error}`);
    return done({ spec });
  }
  const genArgs = g1.results.map((r) => (r as { value: Json[] }).value);
  const deterministic = genArgs.every((a, i) => JSON.stringify(a) === JSON.stringify((g2.results[i] as { value: unknown }).value));
  const arityOk = genArgs.every((a) => a.length === spec.params.length);
  add("generator", deterministic && arityOk, !deterministic ? "same seed gave different inputs" : !arityOk ? "wrong number of args" : undefined);

  // Reference on generated inputs, twice: expected outputs + flakiness.
  const genCases = genArgs.map((args) => ({ args }));
  const r1 = await runCases(ref, ep, genCases, batchTimeout(spec, genCases.length));
  const r2 = await runCases(ref, ep, genCases, batchTimeout(spec, genCases.length));
  if (r1.status !== "ok" || r2.status !== "ok") {
    const bad = r1.status !== "ok" ? r1 : r2;
    add(bad.status === "timeout" ? "time" : "stable", false, describeFailure(bad));
    return done({ spec });
  }
  const failed = r1.results.findIndex((r) => !r.ok);
  if (failed >= 0) {
    add("stable", false, `generated ${failed + 1}: ${(r1.results[failed] as { error: string }).error}`);
    return done({ spec });
  }
  const genExpected = r1.results.map((r) => (r as { value: Json }).value);
  const flaky = r2.results.findIndex((r, i) => !r.ok || !outputsMatch(cmp, r.value, genExpected[i]));
  add("stable", flaky < 0, flaky >= 0 ? `generated ${flaky + 1} gave a different output on the second run` : undefined);

  // Time: every test, worst of the runs we have.
  const times = [
    ...(refLit.status === "ok" ? refLit.results.map((r, i) => ({ name: literal[i].name, ms: r.ok ? r.ms : 0 })) : []),
    ...r1.results.map((r, i) => ({
      name: `generated ${spec.generated[i].kind}/${spec.generated[i].size}#${spec.generated[i].seed}`,
      ms: Math.max(r.ok ? r.ms : 0, r2.results[i].ok ? (r2.results[i] as { ms: number }).ms : 0),
    })),
  ];
  const slow = times.filter((t) => t.ms > spec.limits.timeMs);
  const worst = times.reduce((a, b) => (b.ms > a.ms ? b : a), { name: "", ms: 0 });
  add(
    "time",
    slow.length === 0,
    slow.length ? `over ${spec.limits.timeMs} ms: ${slow.map((s) => `${s.name} ${s.ms.toFixed(0)} ms`).join(", ")}` : `worst ${worst.ms.toFixed(1)} ms (${worst.name})`,
  );

  // Cross-check on fresh random inputs.
  const ccItems = Array.from({ length: spec.crossCheck.cases }, (_, i) => ({ seed: CROSS_CHECK_SEED + i, size: spec.crossCheck.size }));
  const cc = await generateCases(gen, ccItems, 60_000);
  if (cc.status !== "ok" || cc.results.some((r) => !r.ok)) {
    add("cross-check", false, cc.status !== "ok" ? describeFailure(cc) : "generator failed on a cross-check seed");
  } else {
    const ccCases = cc.results.map((r) => ({ args: (r as { value: Json[] }).value }));
    const a = await runCases(ref, ep, ccCases, batchTimeout(spec, ccCases.length));
    const b = await runCases(brute, ep, ccCases, batchTimeout(spec, ccCases.length));
    if (a.status !== "ok" || b.status !== "ok") {
      add("cross-check", false, describeFailure(a.status !== "ok" ? a : b));
    } else {
      const bad = a.results.findIndex((x, i) => {
        const y = b.results[i];
        return !x.ok || !y.ok || !outputsMatch(cmp, x.value, y.value);
      });
      add(
        "cross-check",
        bad < 0,
        bad < 0
          ? `${ccCases.length} random ${spec.crossCheck.size} inputs agree`
          : `seed ${CROSS_CHECK_SEED + bad}: args ${clip(ccCases[bad].args)} reference ${clip(show(a.results[bad]))} brute ${clip(show(b.results[bad]))}`,
      );
    }
  }

  // The resolved suite, in judge order: examples (public), then literal hidden tests, then generated.
  const suite: JudgeTest[] = [
    ...spec.examples.map((e) => ({ visibility: "public" as const, kind: "example" as const, name: "", args: e.args, expected: e.expected })),
    ...spec.tests.map((t) => ({ visibility: "hidden" as const, kind: t.kind, name: t.name, args: t.args, expected: t.expected })),
    ...spec.generated.map((g, i) => ({
      visibility: "hidden" as const,
      kind: g.kind,
      name: `${g.kind} ${g.size} #${g.seed}`,
      args: genArgs[i],
      expected: genExpected[i],
    })),
  ].map((t, i) => ({ ordinal: i + 1, ...t }));

  // Planted wrong solutions must each fail something.
  const wrongDir = join(dir, "wrong");
  if (existsSync(wrongDir)) {
    for (const f of readdirSync(wrongDir).filter((x) => x.endsWith(".py")).sort()) {
      const w = await runCases(join(wrongDir, f), ep, suite, batchTimeout(spec, suite.length));
      const caught = w.status !== "ok" || w.results.some((r, i) => !r.ok || !outputsMatch(cmp, r.value, suite[i].expected));
      add(`wrong/${f}`, caught, caught ? undefined : "passes every test: the suite is too weak");
    }
  }

  return done({ spec, suite });
}

function mismatches(reply: RunReply, cases: { name: string; args: unknown[]; expected: unknown }[], cmp: AlgoProblemSpec["compare"], who: string): [boolean, string?] {
  if (reply.status !== "ok") return [false, describeFailure(reply)];
  const bad = reply.results
    .map((r, i) => ({ r, c: cases[i] }))
    .filter(({ r, c }) => !r.ok || !outputsMatch(cmp, r.value, c.expected));
  if (!bad.length) return [true];
  return [false, bad.slice(0, 3).map(({ r, c }) => `${c.name}: ${who} gave ${clip(show(r))}, expected ${clip(c.expected)}`).join("; ")];
}

function describeFailure(r: { status: string; error?: string }) {
  return r.status === "timeout" ? "timed out" : `${r.status}: ${r.error ?? ""}`;
}

const show = (r: { ok: boolean; value?: unknown; error?: string }) => (r.ok ? r.value : `error ${r.error}`);
const clip = (v: unknown) => {
  const s = JSON.stringify(v) ?? String(v);
  return s.length > 120 ? `${s.slice(0, 117)}...` : s;
};

/** What an importer writes into code_problem_versions + code_problem_tests (one version). */
export function bundle(report: Report, dir: string) {
  const spec = report.spec!;
  return {
    problem: { slug: spec.slug, title: spec.title, difficulty: spec.difficulty, topics: spec.topics, mode: "algo", status: "draft", pool: "practice" },
    version: {
      language: spec.language,
      statement: readFileSync(join(dir, "statement.md"), "utf8"),
      constraints: spec.constraints,
      entrypoint: spec.entrypoint,
      params: spec.params,
      returns: spec.returns,
      starter_code: starterCode(spec),
      reference_solution: readFileSync(join(dir, "reference.py"), "utf8"),
      brute_force_solution: readFileSync(join(dir, "brute.py"), "utf8"),
      compare: spec.compare,
      time_limit_ms: spec.limits.timeMs,
      memory_limit_mb: spec.limits.memoryMb,
      generator: spec.generator,
      validation: { ok: report.ok, checked_at: new Date().toISOString(), checks: report.checks },
    },
    tests: report.suite ?? [],
  };
}

export function problemDirs(slugs: string[] = []) {
  const all = readdirSync(ALGO_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  const unknown = slugs.filter((s) => !all.includes(s));
  if (unknown.length) throw new Error(`no such problem: ${unknown.join(", ")}`);
  return (slugs.length ? slugs : all).map((s) => join(ALGO_DIR, s));
}

async function main() {
  const args = process.argv.slice(2);
  const json = args.includes("--json");
  const bi = args.indexOf("--bundle");
  const bundleDir = bi >= 0 ? args[bi + 1] : null;
  const slugs = args.filter((a, i) => !a.startsWith("--") && !(bi >= 0 && i === bi + 1));

  const reports: Report[] = [];
  for (const dir of problemDirs(slugs)) {
    const r = await validateProblem(dir);
    reports.push(r);
    if (bundleDir && r.ok) {
      mkdirSync(bundleDir, { recursive: true });
      writeFileSync(join(bundleDir, `${r.slug}.json`), JSON.stringify(bundle(r, dir)));
    }
    if (!json) {
      console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.slug}`);
      for (const c of r.checks) if (!c.ok || process.env.VERBOSE) console.log(`      ${c.ok ? "ok  " : "FAIL"} ${c.name}${c.detail ? `: ${c.detail}` : ""}`);
    }
  }
  if (json) console.log(JSON.stringify(reports.map(({ slug, ok, checks }) => ({ slug, ok, checks })), null, 2));
  const failed = reports.filter((r) => !r.ok).length;
  if (!json) console.log(`\n${reports.length - failed}/${reports.length} problems valid`);
  process.exit(failed ? 1 : 0);
}

if (typeof require !== "undefined" && require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(2);
  });
}
