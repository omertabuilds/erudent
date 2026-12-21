/**
 * Code-problem format: one Python practice problem with a reference solution and tests.
 * Pure TS, no imports, so it runs anywhere (scripts, tests, the browser).
 * scripts/validate-code.ts runs each reference solution against its tests with local python3.
 */

export type CodeTest = { args: unknown[]; expected: unknown };

export type CodeProblem = {
  id: string;
  title: string;
  difficulty: "easy" | "medium" | "hard";
  statement: string;
  function_name: string;
  starter_code: string;
  reference_solution: string;
  tests: CodeTest[];
  active: false;
};

export type CodeCheck = { ok: boolean; errors: string[] };

const ID_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const DIFFICULTIES = ["easy", "medium", "hard"];
const STRING_FIELDS = [
  "id",
  "title",
  "difficulty",
  "statement",
  "function_name",
  "starter_code",
  "reference_solution",
] as const;

const PY_KEYWORDS = new Set(
  (
    "False None True and as assert async await break class continue def del elif else except " +
    "finally for from global if import in is lambda nonlocal not or pass raise return try while with yield"
  ).split(" "),
);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Returns null when the value survives JSON round-trip, else a reason with a path. */
function jsonProblem(v: unknown, path: string): string | null {
  if (v === null || typeof v === "string" || typeof v === "boolean") return null;
  if (typeof v === "number") return Number.isFinite(v) ? null : `${path} is ${String(v)}`;
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) {
      if (!(i in v)) return `${path}[${i}] is a hole`;
      const r = jsonProblem(v[i], `${path}[${i}]`);
      if (r) return r;
    }
    return null;
  }
  if (isPlainObject(v)) {
    for (const k of Object.keys(v)) {
      const r = jsonProblem(v[k], `${path}.${k}`);
      if (r) return r;
    }
    return null;
  }
  if (typeof v === "object") return `${path} is not a plain object`;
  return `${path} is ${typeof v}`;
}

export function checkCodeProblem(value: unknown): CodeCheck {
  if (!isPlainObject(value)) {
    const kind = value === null ? "null" : Array.isArray(value) ? "an array" : typeof value;
    return { ok: false, errors: [`problem must be an object, got ${kind}`] };
  }
  const errors: string[] = [];
  const p = value;
  const label = typeof p.id === "string" && p.id.trim() ? `problem "${p.id}"` : "problem (no id)";
  const err = (msg: string) => errors.push(`${label}: ${msg}`);

  for (const key of STRING_FIELDS) {
    if (!(key in p)) err(`missing ${key}`);
    else if (typeof p[key] !== "string") err(`${key} must be a string`);
    else if (!(p[key] as string).trim()) err(`${key} must not be empty`);
  }

  if (typeof p.id === "string" && p.id.trim() && !ID_RE.test(p.id)) err(`id must be kebab-case`);

  if (typeof p.difficulty === "string" && p.difficulty.trim() && !DIFFICULTIES.includes(p.difficulty)) {
    err(`difficulty must be easy, medium or hard, got "${p.difficulty}"`);
  }

  if (!("active" in p)) err("missing active");
  else if (p.active !== false) err("active must be false");

  const fn = p.function_name;
  if (typeof fn === "string" && fn.trim()) {
    if (!IDENT_RE.test(fn)) err(`function_name "${fn}" is not a Python identifier`);
    else if (PY_KEYWORDS.has(fn)) err(`function_name "${fn}" is a Python keyword`);
    else if (typeof p.reference_solution === "string") {
      const defRe = new RegExp(`^def ${escapeRegExp(fn)}\\s*\\(`, "m");
      if (!defRe.test(p.reference_solution)) err(`reference_solution does not define ${fn}()`);
    }
  }

  if (!("tests" in p)) err("missing tests");
  else if (!Array.isArray(p.tests) || p.tests.length === 0) err("tests must be a non-empty array");
  else {
    p.tests.forEach((t: unknown, i: number) => {
      if (!isPlainObject(t)) {
        err(`tests[${i}] must be an object`);
        return;
      }
      if (!Array.isArray(t.args)) err(`tests[${i}].args must be an array`);
      else {
        const r = jsonProblem(t.args, `tests[${i}].args`);
        if (r) err(`${r} (not JSON-safe)`);
      }
      if (!("expected" in t)) err(`tests[${i}] has no expected`);
      else {
        const r = jsonProblem(t.expected, `tests[${i}].expected`);
        if (r) err(`${r} (not JSON-safe)`);
      }
    });
  }

  return { ok: errors.length === 0, errors };
}

export function checkCodeProblemSet(value: unknown): CodeCheck {
  if (!Array.isArray(value)) return { ok: false, errors: ["problem set must be an array"] };
  if (value.length === 0) return { ok: false, errors: ["problem set must not be empty"] };
  const errors: string[] = [];
  const seen = new Set<string>();
  const dupes = new Set<string>();
  value.forEach((item, i) => {
    for (const e of checkCodeProblem(item).errors) errors.push(`[${i}] ${e}`);
    if (isPlainObject(item) && typeof item.id === "string") {
      if (seen.has(item.id)) dupes.add(item.id);
      seen.add(item.id);
    }
  });
  for (const id of dupes) errors.push(`duplicate id "${id}"`);
  return { ok: errors.length === 0, errors };
}
