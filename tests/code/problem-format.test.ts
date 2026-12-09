import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { canonical, checkSpec, outputsMatch, signature, starterCode, type AlgoProblemSpec } from "@/lib/code/problem-format";

// The algo problem format (T-66): the shape rules the validator enforces before running anything.

const sample = (): AlgoProblemSpec =>
  JSON.parse(readFileSync(join(__dirname, "../../content/code/algo/pairs-to-target/problem.json"), "utf8"));

describe("checkSpec", () => {
  test("a seeded problem passes", () => {
    expect(checkSpec(sample(), "pairs-to-target")).toEqual([]);
  });

  test("slug must match its folder", () => {
    expect(checkSpec(sample(), "other-name").join()).toMatch(/doesn't match folder/);
  });

  test("seeded problems must be draft + practice: ranked needs a person", () => {
    expect(checkSpec({ ...sample(), status: "approved" }).join()).toMatch(/status must be "draft"/);
    expect(checkSpec({ ...sample(), pool: "ranked" }).join()).toMatch(/pool must be "practice"/);
  });

  test("the minimum suite: examples, edge, random and max-size tests", () => {
    const s = sample();
    expect(checkSpec({ ...s, examples: s.examples.slice(0, 1) }).join()).toMatch(/at least 2 examples/);
    expect(checkSpec({ ...s, tests: [] }).join()).toMatch(/at least 3 edge tests/);
    expect(checkSpec({ ...s, generated: s.generated.filter((g) => g.kind !== "max") }).join()).toMatch(/max-size/);
    expect(checkSpec({ ...s, generated: s.generated.filter((g) => g.kind !== "random") }).join()).toMatch(/random/);
    expect(checkSpec({ ...s, crossCheck: { cases: 10, size: "small" } }).join()).toMatch(/crossCheck/);
  });

  test("arguments must match the signature", () => {
    const s = sample();
    const bad = { ...s, tests: [...s.tests, { name: "x", kind: "edge" as const, args: [[1]], expected: 0 }] };
    expect(checkSpec(bad).join()).toMatch(/args \(2\)/);
  });

  test("repeated generated seeds are rejected", () => {
    const s = sample();
    expect(checkSpec({ ...s, generated: [...s.generated, s.generated[0]] }).join()).toMatch(/repeat/);
  });

  test("garbage in, errors out", () => {
    expect(checkSpec(null)).toEqual(["spec is not an object"]);
    expect(checkSpec({}).length).toBeGreaterThan(5);
  });
});

describe("outputsMatch", () => {
  test("exact compares JSON values, key order aside", () => {
    expect(outputsMatch({ kind: "exact" }, [[1, 2], [3, 4]], [[1, 2], [3, 4]])).toBe(true);
    expect(outputsMatch({ kind: "exact" }, [[3, 4], [1, 2]], [[1, 2], [3, 4]])).toBe(false);
    expect(outputsMatch({ kind: "exact" }, { b: 1, a: 2 }, { a: 2, b: 1 })).toBe(true);
    expect(outputsMatch({ kind: "exact" }, 1, "1")).toBe(false);
    expect(outputsMatch({ kind: "exact" }, true, 1)).toBe(false);
  });

  test("unordered ignores the order of the top-level list only", () => {
    expect(outputsMatch({ kind: "unordered" }, [[3, 4], [1, 2]], [[1, 2], [3, 4]])).toBe(true);
    expect(outputsMatch({ kind: "unordered" }, [[4, 3]], [[3, 4]])).toBe(false);
    expect(outputsMatch({ kind: "unordered" }, [1, 1, 2], [1, 2, 2])).toBe(false);
    expect(outputsMatch({ kind: "unordered" }, 5, 5)).toBe(false);
  });

  test("float uses a relative tolerance", () => {
    expect(outputsMatch({ kind: "float", tol: 1e-6 }, 0.1 + 0.2, 0.3)).toBe(true);
    expect(outputsMatch({ kind: "float", tol: 1e-6 }, [1e9 + 1], [1e9])).toBe(true);
    expect(outputsMatch({ kind: "float", tol: 1e-6 }, 1.01, 1)).toBe(false);
  });

  test("canonical sorts object keys", () => {
    expect(canonical({ z: [1, { y: 1, x: 2 }], a: null })).toBe('{"a":null,"z":[1,{"x":2,"y":1}]}');
  });
});

test("signature and starter code come from the spec", () => {
  expect(signature(sample())).toBe("def solve(nums: list[int], target: int) -> int:");
  expect(starterCode(sample())).toContain("    pass\n");
});
