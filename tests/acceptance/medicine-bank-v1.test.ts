import { describe, expect, test } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { MCAT_SECTIONS, isValidSubtopicId } from "@/lib/medicine";

const ROOT = resolve(__dirname, "../..");
const V0 = join(ROOT, "supabase/questions/medicine-practice-v0.json");
const V1 = join(ROOT, "supabase/questions/medicine-practice-v1.json");
const DB_TEST = join(ROOT, "tests/db/medicine_bank.test.ts");
const SCRIPT = join(ROOT, "scripts/import-questions.ts");

type Draft = {
  id: unknown;
  discipline: unknown;
  section: unknown;
  topic: unknown;
  subtopic: unknown;
  tier: unknown;
  prompt: unknown;
  choices: unknown;
  answer: unknown;
  solution: unknown;
  active: unknown;
};

function load(p: string): Draft[] {
  expect(existsSync(p), `${p} should exist`).toBe(true);
  const data = JSON.parse(readFileSync(p, "utf8"));
  expect(Array.isArray(data)).toBe(true);
  return data as Draft[];
}

const norm = (s: unknown) =>
  String(s)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

const ALL_TOPICS = MCAT_SECTIONS.flatMap((s) => s.topics.map((t) => t.id));

describe("medicine practice bank v1", () => {
  test("has exactly 100 drafts", () => {
    expect(load(V1)).toHaveLength(100);
  });

  test("every draft is an inactive medicine question with valid tier, solution and subtopic", () => {
    for (const q of load(V1)) {
      const id = String(q.id);
      expect(q.active, id).toBe(false);
      expect(q.discipline, id).toBe("medicine");
      expect(Number.isInteger(q.tier) && (q.tier as number) >= 1 && (q.tier as number) <= 6, id).toBe(true);
      expect(typeof q.solution === "string" && q.solution.trim().length > 0, id).toBe(true);
      expect(typeof q.prompt === "string" && q.prompt.trim().length > 0, id).toBe(true);
      expect(isValidSubtopicId(q.section, q.topic, q.subtopic), `${id}: ${String(q.subtopic)}`).toBe(true);
    }
  });

  test("choices have 4 or 5 unique non-empty options and an in-range integer answer", () => {
    for (const q of load(V1)) {
      const id = String(q.id);
      expect(Array.isArray(q.choices), id).toBe(true);
      const choices = q.choices as unknown[];
      expect([4, 5], id).toContain(choices.length);
      expect(choices.every((c) => typeof c === "string" && c.trim().length > 0), id).toBe(true);
      expect(new Set(choices.map(norm)).size, id).toBe(choices.length);
      expect(Number.isInteger(q.answer), id).toBe(true);
      expect(q.answer as number, id).toBeGreaterThanOrEqual(0);
      expect(q.answer as number, id).toBeLessThan(choices.length);
    }
  });

  test("ids are kebab-case with a v1- prefix and unique across v0 and v1", () => {
    const v1 = load(V1);
    for (const q of v1) expect(String(q.id), String(q.id)).toMatch(/^v1-[a-z0-9]+(-[a-z0-9]+)*$/);
    const ids = [...load(V0), ...v1].map((q) => q.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("prompts are unique across v0 and v1 (case, whitespace and punctuation ignored)", () => {
    const prompts = [...load(V0), ...load(V1)].map((q) => norm(q.prompt));
    const dupes = prompts.filter((p, i) => prompts.indexOf(p) !== i);
    expect(dupes).toEqual([]);
  });

  test("combined v0+v1 covers every MCAT topic and max per topic is at most 2x the thinnest", () => {
    const counts = new Map<string, number>(ALL_TOPICS.map((t) => [t, 0]));
    for (const q of [...load(V0), ...load(V1)]) counts.set(String(q.topic), (counts.get(String(q.topic)) ?? 0) + 1);
    expect(counts.size).toBe(ALL_TOPICS.length);
    const values = [...counts.values()];
    const min = Math.min(...values);
    const max = Math.max(...values);
    expect(min, JSON.stringify(Object.fromEntries(counts))).toBeGreaterThan(0);
    expect(max, JSON.stringify(Object.fromEntries(counts))).toBeLessThanOrEqual(2 * min);
  });

  test("answer key is not skewed by position or by longest-choice bias", () => {
    const v1 = load(V1);
    const byIndex = new Map<number, number>();
    let longestIsAnswer = 0;
    for (const q of v1) {
      const a = q.answer as number;
      byIndex.set(a, (byIndex.get(a) ?? 0) + 1);
      const lens = (q.choices as string[]).map((c) => c.length);
      const maxLen = Math.max(...lens);
      if (lens[a] === maxLen && lens.filter((l) => l === maxLen).length === 1) longestIsAnswer++;
    }
    expect(byIndex.size).toBeGreaterThanOrEqual(3);
    for (const [idx, n] of byIndex) expect(n, `answer index ${idx}`).toBeLessThanOrEqual(Math.floor(v1.length * 0.4));
    expect(longestIsAnswer).toBeLessThanOrEqual(Math.floor(v1.length * 0.5));
  });
});

describe("bank test covers v1 without dropping v0 checks", () => {
  test("tests/db/medicine_bank.test.ts reads both files and keeps the 60-draft v0 check", () => {
    const src = readFileSync(DB_TEST, "utf8");
    expect(src).toContain("medicine-practice-v0.json");
    expect(src).toContain("medicine-practice-v1.json");
    expect(src).toMatch(/toHaveLength\(60\)/);
    expect(src).toMatch(/toHaveLength\(100\)/);
  });
});

describe("import-questions --file accepts v1", () => {
  test("--file v1 --dry validates 100 drafts without any env", () => {
    expect(existsSync(V1), "medicine-practice-v1.json should exist").toBe(true);
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.NOTION_TOKEN;
    delete env.SUPABASE_SERVICE_ROLE_KEY;
    delete env.NEXT_PUBLIC_SUPABASE_URL;
    const r = spawnSync(process.execPath, ["--import", "tsx", SCRIPT, "--file", V1, "--dry"], {
      cwd: ROOT,
      env,
      encoding: "utf8",
      timeout: 50_000,
    });
    const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
    expect(r.status, out).toBe(0);
    expect(out).toMatch(/\b100\b/);
  }, 60_000);
});
