import { describe, expect, test } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

// Code problem format: a pure TS checker, 15 original Python drafts that pass it,
// and an `npm run validate-code` entry that runs reference solutions with local python3.

const ROOT = resolve(__dirname, "../..");
const LIB = join(ROOT, "src/lib/code-problem.ts");
const BANK = join(ROOT, "supabase/code-problems/practice-v0.json");
const SCRIPT = join(ROOT, "scripts/validate-code.ts");

type Check = { ok: boolean; errors: string[] };
type Mod = { checkCodeProblem: (v: unknown) => Check; checkCodeProblemSet: (v: unknown) => Check };

async function load(): Promise<Mod> {
  expect(existsSync(LIB), "src/lib/code-problem.ts should exist").toBe(true);
  const mod = (await import(/* @vite-ignore */ LIB)) as Partial<Mod>;
  expect(typeof mod.checkCodeProblem).toBe("function");
  expect(typeof mod.checkCodeProblemSet).toBe("function");
  return mod as Mod;
}

const good = {
  id: "sum-two",
  title: "Sum of two",
  difficulty: "easy",
  statement: "Return a + b.",
  function_name: "add",
  starter_code: "def add(a, b):\n    pass\n",
  reference_solution: "def add(a, b):\n    return a + b\n",
  tests: [
    { args: [1, 2], expected: 3 },
    { args: [-1, 1], expected: 0 },
  ],
  active: false,
};

const expectBad = (r: Check, label: string) => {
  expect(r.ok, label).toBe(false);
  expect(r.errors.length, label).toBeGreaterThan(0);
};

describe("checkCodeProblem", () => {
  test("accepts a well-formed problem", async () => {
    const { checkCodeProblem } = await load();
    expect(checkCodeProblem(good)).toEqual({ ok: true, errors: [] });
  });

  test("rejects non-objects and every missing field", async () => {
    const { checkCodeProblem } = await load();
    for (const v of [null, undefined, [], "x", 3, true]) expectBad(checkCodeProblem(v), String(v));
    for (const key of Object.keys(good)) {
      const copy: Record<string, unknown> = { ...good };
      delete copy[key];
      expectBad(checkCodeProblem(copy), `missing ${key}`);
    }
  });

  test("rejects bad ids, difficulty, active flag and tests", async () => {
    const { checkCodeProblem } = await load();
    expectBad(checkCodeProblem({ ...good, id: "Sum Two" }), "id");
    expectBad(checkCodeProblem({ ...good, title: "  " }), "blank title");
    expectBad(checkCodeProblem({ ...good, difficulty: "extreme" }), "difficulty");
    expectBad(checkCodeProblem({ ...good, active: true }), "active");
    expectBad(checkCodeProblem({ ...good, tests: [] }), "empty tests");
    expectBad(checkCodeProblem({ ...good, tests: [{ args: 1, expected: 2 }] }), "args not array");
    expectBad(checkCodeProblem({ ...good, tests: [{ args: [1, 2] }] }), "no expected");
  });

  test("rejects function names that aren't usable Python or aren't defined", async () => {
    const { checkCodeProblem } = await load();
    expectBad(checkCodeProblem({ ...good, function_name: "1add" }), "leading digit");
    expectBad(checkCodeProblem({ ...good, function_name: "my-func" }), "dash");
    expectBad(checkCodeProblem({ ...good, function_name: "class" }), "keyword");
    expectBad(checkCodeProblem({ ...good, function_name: "sub" }), "not defined in reference");
  });

  test("rejects values JSON can't round-trip", async () => {
    const { checkCodeProblem } = await load();
    expectBad(checkCodeProblem({ ...good, tests: [{ args: [1, 2], expected: Number.NaN }] }), "NaN");
    expectBad(checkCodeProblem({ ...good, tests: [{ args: [Number.POSITIVE_INFINITY, 2], expected: 3 }] }), "Infinity");
    expectBad(checkCodeProblem({ ...good, tests: [{ args: [[1, undefined]], expected: 3 }] }), "nested undefined");
    expect(checkCodeProblem({ ...good, tests: [{ args: [[1, 2], { k: "v" }, null, true], expected: null }] }).ok).toBe(true);
  });
});

describe("checkCodeProblemSet", () => {
  test("rejects non-arrays, empty sets and duplicate ids", async () => {
    const { checkCodeProblemSet } = await load();
    expectBad(checkCodeProblemSet({}), "object");
    expectBad(checkCodeProblemSet([]), "empty");
    const dup = checkCodeProblemSet([good, { ...good }]);
    expectBad(dup, "duplicate");
    expect(dup.errors.join("\n")).toContain("sum-two");
    expect(checkCodeProblemSet([good, { ...good, id: "sum-three" }]).ok).toBe(true);
  });
});

describe("practice bank and validate-code", () => {
  test("practice-v0.json has 15 inactive problems that pass the checker", async () => {
    const { checkCodeProblemSet } = await load();
    expect(existsSync(BANK), "supabase/code-problems/practice-v0.json should exist").toBe(true);
    const bank = JSON.parse(readFileSync(BANK, "utf8")) as { id: string; active: unknown }[];
    expect(Array.isArray(bank)).toBe(true);
    expect(bank).toHaveLength(15);
    expect(checkCodeProblemSet(bank)).toEqual({ ok: true, errors: [] });
    expect(bank.every((p) => p.active === false)).toBe(true);
    expect(new Set(bank.map((p) => p.id)).size).toBe(15);
  });

  test("npm run validate-code runs scripts/validate-code.ts", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> };
    expect(pkg.scripts["validate-code"]).toMatch(/scripts\/validate-code\.ts/);
  });

  test("validate-code runs python3 in isolated mode with a timeout", () => {
    expect(existsSync(SCRIPT), "scripts/validate-code.ts should exist").toBe(true);
    const src = readFileSync(SCRIPT, "utf8");
    expect(src).toMatch(/python3/);
    expect(src).toMatch(/["']-I["']/);
    expect(src).toMatch(/timeout/);
  });

  test("the format checker stays free of node imports", () => {
    expect(existsSync(LIB)).toBe(true);
    expect(readFileSync(LIB, "utf8")).not.toMatch(/from\s+["']node:|require\(/);
  });
});
