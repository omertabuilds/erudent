import { beforeAll, describe, expect, test } from "vitest";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ALGO_DIR, problemDirs, validateProblem, type Report } from "../../scripts/code/validate-problems";

// The seeded algo bank (T-66): every problem passes the validator against its own reference solution,
// and the validator itself catches broken problems. Needs python3 (skipped without it).

const hasPython = (() => {
  try {
    execFileSync(process.env.PYTHON ?? "python3", ["--version"]);
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!hasPython)("seeded algo problems", () => {
  let reports: Report[];

  beforeAll(async () => {
    reports = [];
    for (const dir of problemDirs()) reports.push(await validateProblem(dir));
  }, 300_000);

  test("there are 15, all easy or medium", () => {
    expect(reports).toHaveLength(15);
    const diffs = new Set(reports.map((r) => r.spec?.difficulty));
    expect([...diffs].sort()).toEqual(["easy", "medium"]);
  });

  test("they cover arrays, strings, hashing, two pointers and sorting", () => {
    const topics = new Set(reports.flatMap((r) => r.spec?.topics ?? []));
    for (const t of ["arrays", "strings", "hashing", "two pointers", "sorting"]) expect(topics).toContain(t);
  });

  test("every one passes every check", () => {
    const failing = reports.filter((r) => !r.ok).map((r) => `${r.slug}: ${r.checks.filter((c) => !c.ok).map((c) => `${c.name} ${c.detail ?? ""}`).join("; ")}`);
    expect(failing).toEqual([]);
  });

  test("every one is a practice-only draft", () => {
    for (const r of reports) expect([r.spec?.status, r.spec?.pool]).toEqual(["draft", "practice"]);
  });

  test("the resolved suite: examples public first, then hidden edge, random and max tests", () => {
    for (const r of reports) {
      const suite = r.suite!;
      const pub = suite.filter((t) => t.visibility === "public");
      expect(pub.every((t) => t.kind === "example")).toBe(true);
      expect(suite.slice(0, pub.length)).toEqual(pub);
      const kinds = new Set(suite.filter((t) => t.visibility === "hidden").map((t) => t.kind));
      expect([...kinds].sort()).toEqual(["edge", "max", "random"]);
      expect(suite.map((t) => t.ordinal)).toEqual(suite.map((_, i) => i + 1));
    }
  });
});

describe.skipIf(!hasPython)("the validator catches broken problems", () => {
  let dir: string;

  const broken = async (edit: (d: string) => void) => {
    dir = join(mkdtempSync(join(tmpdir(), "algo-")), "pairs-to-target");
    cpSync(join(ALGO_DIR, "pairs-to-target"), dir, { recursive: true });
    edit(dir);
    const r = await validateProblem(dir);
    rmSync(join(dir, ".."), { recursive: true, force: true });
    return r;
  };
  const failed = (r: Report) => r.checks.filter((c) => !c.ok).map((c) => c.name);

  test("a wrong expected value in a hand-written test", async () => {
    const r = await broken((d) => {
      const spec = JSON.parse(readFileSync(join(d, "problem.json"), "utf8"));
      spec.tests[0].expected = 99;
      writeFileSync(join(d, "problem.json"), JSON.stringify(spec));
    });
    expect(failed(r)).toEqual(expect.arrayContaining(["reference", "brute"]));
  });

  test("a reference that disagrees with brute force on random inputs", async () => {
    const r = await broken((d) =>
      writeFileSync(
        join(d, "reference.py"),
        "def solve(nums, target):\n    if len(nums) > 6:\n        return 0\n" +
          "    return sum(1 for i in range(len(nums)) for j in range(i + 1, len(nums)) if nums[i] + nums[j] == target)\n",
      ),
    );
    expect(failed(r)).toContain("cross-check");
  });

  test("a non-deterministic generator", async () => {
    const r = await broken((d) =>
      writeFileSync(join(d, "gen.py"), "import random as R\ndef generate(rng, size):\n    return [[R.randint(0, 9) for _ in range(5)], 3]\n"),
    );
    expect(failed(r)).toContain("generator");
  });

  test("a reference too slow for the max-size tests", async () => {
    const r = await broken((d) => {
      writeFileSync(join(d, "reference.py"), readFileSync(join(d, "brute.py"), "utf8"));
      // Only the max-size tests and the edge tests needed for a valid spec: keeps the timeout short.
      const spec = JSON.parse(readFileSync(join(d, "problem.json"), "utf8"));
      spec.generated = spec.generated.filter((g: { kind: string }) => g.kind === "max").slice(0, 1);
      spec.tests.push(...[1, 2, 3].map((i) => ({ name: `r${i}`, kind: "random", args: [[i, i], 2 * i], expected: 1 })));
      writeFileSync(join(d, "problem.json"), JSON.stringify(spec));
    });
    expect(failed(r)).toContain("time");
  }, 120_000);

  test("a planted wrong solution that passes everything", async () => {
    const r = await broken((d) => writeFileSync(join(d, "wrong", "w2.py"), readFileSync(join(d, "reference.py"), "utf8")));
    expect(failed(r)).toEqual(["wrong/w2.py"]);
  });
});
