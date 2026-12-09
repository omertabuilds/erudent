/**
 * Algo problem format (T-66). One folder per problem under content/code/algo/<slug>/:
 *
 *   problem.json   this spec (metadata, signature, examples, edge tests, generated-test plan)
 *   statement.md   what the player reads
 *   reference.py   the intended solution: def <entrypoint>(...)
 *   brute.py       an obviously-correct slow solution, same signature, for the cross-check
 *   gen.py         def generate(rng, size) -> list of args, for random + max-size tests
 *   wrong/*.py     optional planted wrong solutions: each must fail at least one test
 *
 * Examples are the public tests (shown, runnable in the browser). Everything else is hidden and
 * only ever goes to the judge. Expected outputs of generated tests come from the reference
 * solution, which the cross-check against brute.py keeps honest.
 *
 * Pure: no fs, no processes. scripts/code/validate-problems.ts does the running.
 */

export const DIFFICULTIES = ["easy", "medium", "hard"] as const;
export type Difficulty = (typeof DIFFICULTIES)[number];

export const PROBLEM_STATUSES = ["draft", "validated", "approved", "retired"] as const;
export type ProblemStatus = (typeof PROBLEM_STATUSES)[number];

export type Compare = { kind: "exact" } | { kind: "unordered" } | { kind: "float"; tol: number };

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

export type Example = { args: Json[]; expected: Json; explanation?: string };
export type LiteralTest = { name: string; kind: "edge" | "random" | "max"; args: Json[]; expected: Json };
export type GeneratedTest = { kind: "random" | "max"; size: "small" | "medium" | "max"; seed: number };

export type AlgoProblemSpec = {
  slug: string;
  title: string;
  difficulty: Difficulty;
  topics: string[];
  /** Seeded problems are always draft + practice. Ranked needs a person's approval in the database. */
  status: "draft";
  pool: "practice";
  language: "python";
  entrypoint: string;
  params: { name: string; type: string }[];
  returns: string;
  compare: Compare;
  limits: { timeMs: number; memoryMb: number };
  constraints: string[];
  examples: Example[];
  tests: LiteralTest[];
  generated: GeneratedTest[];
  crossCheck: { cases: number; size: "small" | "medium" };
  generator: { source: string; batch?: string };
};

/** One test as the judge sees it: arguments in, expected value out. */
export type JudgeTest = {
  ordinal: number;
  visibility: "public" | "hidden";
  kind: "example" | "edge" | "random" | "max";
  name: string;
  args: Json[];
  expected: Json;
};

/** What the minimum suite must contain before a problem can pass validation. */
export const SUITE_MINIMUMS = { examples: 2, edge: 3, random: 3, max: 1, crossCheck: 100 } as const;

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Every problem with a spec's shape and content rules. Empty when it's fine. */
export function checkSpec(raw: unknown, folderName?: string): string[] {
  const errors: string[] = [];
  if (!isObj(raw)) return ["spec is not an object"];
  const s = raw as Partial<AlgoProblemSpec>;

  if (typeof s.slug !== "string" || !SLUG.test(s.slug) || s.slug.length > 64) errors.push("slug must be kebab-case, ≤ 64 chars");
  if (folderName !== undefined && s.slug !== folderName) errors.push(`slug "${s.slug}" doesn't match folder "${folderName}"`);
  if (typeof s.title !== "string" || s.title.length < 1 || s.title.length > 120) errors.push("title must be 1–120 chars");
  if (!DIFFICULTIES.includes(s.difficulty as Difficulty)) errors.push("difficulty must be easy, medium or hard");
  if (!Array.isArray(s.topics) || s.topics.length === 0 || !s.topics.every((t) => typeof t === "string"))
    errors.push("topics must be a non-empty list of strings");
  if (s.status !== "draft") errors.push('status must be "draft" (approval happens in the database, by a person)');
  if (s.pool !== "practice") errors.push('pool must be "practice" (ranked needs approval)');
  if (s.language !== "python") errors.push('language must be "python"');
  if (typeof s.entrypoint !== "string" || !IDENT.test(s.entrypoint)) errors.push("entrypoint must be a Python identifier");
  if (!Array.isArray(s.params) || !s.params.every((p) => isObj(p) && typeof p.name === "string" && IDENT.test(p.name) && typeof p.type === "string"))
    errors.push("params must be [{name, type}]");
  if (typeof s.returns !== "string" || !s.returns) errors.push("returns must name a type");
  if (!isCompare(s.compare)) errors.push('compare must be {"kind":"exact"|"unordered"} or {"kind":"float","tol":n}');
  if (!isObj(s.limits) || !(Number(s.limits.timeMs) >= 100 && Number(s.limits.timeMs) <= 20000) || !(Number(s.limits.memoryMb) >= 16))
    errors.push("limits must have timeMs 100–20000 and memoryMb ≥ 16");
  if (!Array.isArray(s.constraints) || s.constraints.length === 0) errors.push("constraints must list at least one line");

  const arity = Array.isArray(s.params) ? s.params.length : -1;
  const argsOk = (a: unknown) => Array.isArray(a) && a.length === arity;

  if (!Array.isArray(s.examples) || s.examples.length < SUITE_MINIMUMS.examples) {
    errors.push(`at least ${SUITE_MINIMUMS.examples} examples`);
  } else {
    s.examples.forEach((e, i) => {
      if (!isObj(e) || !argsOk(e.args) || !("expected" in e)) errors.push(`example ${i + 1}: needs args (${arity}) and expected`);
    });
  }

  const tests = Array.isArray(s.tests) ? s.tests : [];
  if (!Array.isArray(s.tests)) errors.push("tests must be a list");
  tests.forEach((t, i) => {
    if (!isObj(t) || !argsOk(t.args) || !("expected" in t) || typeof t.name !== "string" || !["edge", "random", "max"].includes(t.kind as string))
      errors.push(`test ${i + 1}: needs name, kind (edge|random|max), args (${arity}) and expected`);
  });

  const generated = Array.isArray(s.generated) ? s.generated : [];
  if (!Array.isArray(s.generated)) errors.push("generated must be a list");
  generated.forEach((g, i) => {
    if (!isObj(g) || !["random", "max"].includes(g.kind as string) || !["small", "medium", "max"].includes(g.size as string) || !Number.isInteger(g.seed))
      errors.push(`generated ${i + 1}: needs kind (random|max), size (small|medium|max) and an integer seed`);
  });
  const seeds = generated.map((g) => `${g.kind}:${g.size}:${g.seed}`);
  if (new Set(seeds).size !== seeds.length) errors.push("generated tests repeat a (kind, size, seed)");

  const count = (k: string) => tests.filter((t) => t.kind === k).length + generated.filter((g) => g.kind === k).length;
  if (count("edge") < SUITE_MINIMUMS.edge) errors.push(`at least ${SUITE_MINIMUMS.edge} edge tests`);
  if (count("random") < SUITE_MINIMUMS.random) errors.push(`at least ${SUITE_MINIMUMS.random} random tests`);
  if (count("max") < SUITE_MINIMUMS.max) errors.push(`at least ${SUITE_MINIMUMS.max} max-size test`);

  if (!isObj(s.crossCheck) || !(Number(s.crossCheck.cases) >= SUITE_MINIMUMS.crossCheck) || !["small", "medium"].includes(s.crossCheck.size as string))
    errors.push(`crossCheck must run ≥ ${SUITE_MINIMUMS.crossCheck} cases at size small|medium`);
  if (!isObj(s.generator) || typeof s.generator.source !== "string") errors.push("generator.source is required");

  return errors;
}

function isCompare(c: unknown): c is Compare {
  if (!isObj(c)) return false;
  if (c.kind === "exact" || c.kind === "unordered") return true;
  return c.kind === "float" && typeof c.tol === "number" && c.tol > 0;
}

/** Canonical JSON: object keys sorted, so equal values compare equal as strings. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (isObj(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`;
  return JSON.stringify(v) ?? "null";
}

/** Does `actual` count as `expected` under this problem's comparison? */
export function outputsMatch(compare: Compare, actual: unknown, expected: unknown): boolean {
  switch (compare.kind) {
    case "exact":
      return canonical(actual) === canonical(expected);
    case "unordered":
      if (!Array.isArray(actual) || !Array.isArray(expected) || actual.length !== expected.length) return false;
      return canonical(actual.map(canonical).sort()) === canonical(expected.map(canonical).sort());
    case "float":
      return floatsMatch(actual, expected, compare.tol);
  }
}

function floatsMatch(a: unknown, e: unknown, tol: number): boolean {
  if (typeof a === "number" && typeof e === "number") return Math.abs(a - e) <= tol * Math.max(1, Math.abs(e));
  if (Array.isArray(a) && Array.isArray(e)) return a.length === e.length && a.every((x, i) => floatsMatch(x, e[i], tol));
  return canonical(a) === canonical(e);
}

/** Python signature line for the starter code: `def solve(nums: list[int], k: int) -> int:` */
export function signature(spec: Pick<AlgoProblemSpec, "entrypoint" | "params" | "returns">): string {
  return `def ${spec.entrypoint}(${spec.params.map((p) => `${p.name}: ${p.type}`).join(", ")}) -> ${spec.returns}:`;
}

export function starterCode(spec: Pick<AlgoProblemSpec, "entrypoint" | "params" | "returns">): string {
  return `${signature(spec)}\n    # Write your solution here.\n    pass\n`;
}
