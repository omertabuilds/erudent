import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkCodeProblem, checkCodeProblemSet } from "@/lib/code-problem";

const good = {
  id: "add-two",
  title: "Add two",
  difficulty: "easy",
  statement: "Return a + b.",
  function_name: "add",
  starter_code: "def add(a, b):\n    pass\n",
  reference_solution: "import math\n\ndef add(a, b):\n    return a + b\n",
  tests: [{ args: [1, 2], expected: 3 }],
  active: false,
};

const bad = (v: unknown) => {
  const r = checkCodeProblem(v);
  expect(r.ok).toBe(false);
  expect(r.errors.length).toBeGreaterThan(0);
  return r;
};

describe("checkCodeProblem", () => {
  test("accepts a good problem, including a def after other lines", () => {
    expect(checkCodeProblem(good)).toEqual({ ok: true, errors: [] });
    for (const d of ["easy", "medium", "hard"]) expect(checkCodeProblem({ ...good, difficulty: d }).ok).toBe(true);
    expect(checkCodeProblem({ ...good, reference_solution: "def add (a, b):\n    return a + b\n" }).ok).toBe(true);
  });

  test("rejects null, arrays and primitives", () => {
    for (const v of [null, undefined, [], [good], "x", 3, true]) bad(v);
  });

  test("rejects missing, wrong-typed and blank fields", () => {
    for (const key of Object.keys(good)) {
      const copy: Record<string, unknown> = { ...good };
      delete copy[key];
      bad(copy);
      bad({ ...good, [key]: 42 });
    }
    for (const key of ["id", "title", "statement", "starter_code", "reference_solution", "function_name"]) {
      bad({ ...good, [key]: " \n\t" });
    }
  });

  test("rejects non-kebab ids and names the id in errors", () => {
    for (const id of ["Add-Two", "add_two", "add--two", "-add", "add-", "add two"]) bad({ ...good, id });
    expect(bad({ ...good, title: "" }).errors.join("\n")).toContain("add-two");
  });

  test("rejects bad difficulty and active flags", () => {
    bad({ ...good, difficulty: "Easy" });
    bad({ ...good, difficulty: "extreme" });
    for (const active of [true, "false", 0, null]) bad({ ...good, active });
  });

  test("rejects bad tests", () => {
    bad({ ...good, tests: [] });
    bad({ ...good, tests: {} });
    bad({ ...good, tests: [null] });
    bad({ ...good, tests: [{ args: 1, expected: 2 }] });
    bad({ ...good, tests: [{ args: [1, 2] }] });
    expect(checkCodeProblem({ ...good, tests: [{ args: [], expected: null }] }).ok).toBe(true);
  });

  test("rejects function names that aren't Python identifiers or are keywords", () => {
    for (const fn of ["1add", "my-func", "a b", "", "é"]) bad({ ...good, function_name: fn });
    for (const kw of ["class", "def", "None", "True", "lambda", "yield", "async"]) {
      bad({ ...good, function_name: kw, reference_solution: `def ${kw}(a, b):\n    return 1\n` });
    }
  });

  test("rejects a reference solution that doesn't define the function at line start", () => {
    bad({ ...good, function_name: "sub" });
    bad({ ...good, reference_solution: "    def add(a, b):\n        return a + b\n" });
    bad({ ...good, reference_solution: "def adder(a, b):\n    return a + b\n" });
  });

  test("rejects values JSON can't round-trip at any depth", () => {
    const withExpected = (expected: unknown) => ({ ...good, tests: [{ args: [1], expected }] });
    const withArgs = (args: unknown[]) => ({ ...good, tests: [{ args, expected: 1 }] });
    bad(withExpected(Number.NaN));
    bad(withExpected(Number.NEGATIVE_INFINITY));
    bad(withExpected(undefined));
    bad(withExpected(() => 1));
    bad(withExpected(BigInt(1)));
    bad(withExpected(Symbol("s")));
    bad(withExpected(new Date(0)));
    bad(withExpected(new Map()));
    bad(withArgs([[1, [2, [Number.POSITIVE_INFINITY]]]]));
    bad(withArgs([{ a: { b: undefined } }]));
    bad(withArgs([[1, undefined]]));
    expect(
      checkCodeProblem(withArgs([null, true, false, 0, -1.5, "s", [], {}, [1, [2, { k: ["v", null] }]]])).ok,
    ).toBe(true);
  });
});

describe("checkCodeProblemSet", () => {
  test("rejects non-arrays and empty arrays", () => {
    for (const v of [null, {}, "x", good]) expect(checkCodeProblemSet(v).ok).toBe(false);
    expect(checkCodeProblemSet([]).ok).toBe(false);
  });

  test("returns every item's errors and reports duplicate ids", () => {
    const r = checkCodeProblemSet([{ ...good, id: "one", active: true }, { ...good, id: "two", title: "" }]);
    expect(r.ok).toBe(false);
    const text = r.errors.join("\n");
    expect(text).toContain("one");
    expect(text).toContain("two");

    const dup = checkCodeProblemSet([good, { ...good, id: "other" }, { ...good }]);
    expect(dup.ok).toBe(false);
    expect(dup.errors.join("\n")).toContain("add-two");
    expect(checkCodeProblemSet([good, { ...good, id: "other" }])).toEqual({ ok: true, errors: [] });
  });
});

describe("practice-v0.json", () => {
  const bank = JSON.parse(
    readFileSync(join(__dirname, "../../supabase/code-problems/practice-v0.json"), "utf8"),
  ) as { id: string; difficulty: string; tests: unknown[] }[];

  test("has 15 problems that pass the checker", () => {
    expect(bank).toHaveLength(15);
    expect(checkCodeProblemSet(bank)).toEqual({ ok: true, errors: [] });
  });

  test("mixes difficulties and has 4-8 tests per problem", () => {
    expect(new Set(bank.map((p) => p.difficulty))).toEqual(new Set(["easy", "medium", "hard"]));
    for (const p of bank) {
      expect(p.tests.length, p.id).toBeGreaterThanOrEqual(4);
      expect(p.tests.length, p.id).toBeLessThanOrEqual(8);
    }
  });
});
