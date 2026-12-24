import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { MCAT_SECTIONS, isValidSubtopicId } from "@/lib/medicine";

// No database: checks the medicine-practice-v0.json and medicine-practice-v1.json drafts against the MCAT tree before they're imported.

type Draft = {
  id: string;
  section: string;
  topic: string;
  subtopic: string;
  prompt: string;
  choices: string[];
  answer: number;
  active: boolean;
  verified?: unknown;
};

const ROOT = resolve(__dirname, "../..");
const BANK = join(ROOT, "supabase/questions/medicine-practice-v0.json");
const bank = JSON.parse(readFileSync(BANK, "utf8")) as Draft[];
const BANK_V1 = join(ROOT, "supabase/questions/medicine-practice-v1.json");
const bankV1 = JSON.parse(readFileSync(BANK_V1, "utf8")) as Draft[];

const normalizePrompt = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

describe("medicine practice bank file", () => {
  test("is an array of 60 drafts", () => {
    expect(Array.isArray(bank)).toBe(true);
    expect(bank).toHaveLength(60);
  });

  test("every draft is inactive", () => {
    for (const q of bank) expect(q.active, q.id).toBe(false);
  });

  test("every draft has 4 or 5 choices and an in-range integer answer", () => {
    for (const q of bank) {
      expect([4, 5], q.id).toContain(q.choices.length);
      expect(Number.isInteger(q.answer), q.id).toBe(true);
      expect(q.answer, q.id).toBeGreaterThanOrEqual(0);
      expect(q.answer, q.id).toBeLessThan(q.choices.length);
    }
  });

  test("every (section, topic, subtopic) is in the MCAT tree", () => {
    for (const q of bank) expect(isValidSubtopicId(q.section, q.topic, q.subtopic), q.id).toBe(true);
  });

  test("every draft has a verified marker that is a real YYYY-MM-DD date", () => {
    const isIsoDate = (v: unknown) => {
      if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
      const d = new Date(`${v}T00:00:00Z`);
      return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
    };
    expect(isIsoDate(undefined)).toBe(false);
    expect(isIsoDate("")).toBe(false);
    expect(isIsoDate(20261220)).toBe(false);
    expect(isIsoDate("2026-02-30")).toBe(false);
    for (const q of bank) expect(isIsoDate(q.verified), q.id).toBe(true);
  });

  test("isValidSubtopicId rejects an unknown subtopic id", () => {
    expect(isValidSubtopicId("bio-biochem", "organ-systems", "not-a-real-subtopic")).toBe(false);
  });
});

describe("medicine practice bank v1 file", () => {
  test("is an array of 100 drafts", () => {
    expect(Array.isArray(bankV1)).toBe(true);
    expect(bankV1).toHaveLength(100);
  });

  test("every draft is inactive", () => {
    for (const q of bankV1) expect(q.active, q.id).toBe(false);
  });

  test("every draft has 4 or 5 choices and an in-range integer answer", () => {
    for (const q of bankV1) {
      expect([4, 5], q.id).toContain(q.choices.length);
      expect(Number.isInteger(q.answer), q.id).toBe(true);
      expect(q.answer, q.id).toBeGreaterThanOrEqual(0);
      expect(q.answer, q.id).toBeLessThan(q.choices.length);
    }
  });

  test("every (section, topic, subtopic) is in the MCAT tree", () => {
    for (const q of bankV1) expect(isValidSubtopicId(q.section, q.topic, q.subtopic), q.id).toBe(true);
  });

  test("every id starts with v1-", () => {
    for (const q of bankV1) expect(q.id.startsWith("v1-"), q.id).toBe(true);
  });
});

describe("medicine practice banks v0 + v1 combined", () => {
  const all = [...bank, ...bankV1];

  test("ids are unique across both files", () => {
    const ids = all.map((q) => q.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("normalized prompts are unique across both files", () => {
    const prompts = all.map((q) => normalizePrompt(q.prompt));
    const dupes = prompts.filter((p, i) => prompts.indexOf(p) !== i);
    expect(dupes).toEqual([]);
  });

  test("per-topic counts over all MCAT topics have max <= 2x min", () => {
    const topics = MCAT_SECTIONS.flatMap((s) => s.topics.map((t) => t.id));
    const counts = new Map<string, number>(topics.map((t) => [t, 0]));
    for (const q of all) counts.set(q.topic, (counts.get(q.topic) ?? 0) + 1);
    expect(counts.size).toBe(topics.length);
    const values = [...counts.values()];
    const min = Math.min(...values);
    expect(min).toBeGreaterThan(0);
    expect(Math.max(...values)).toBeLessThanOrEqual(2 * min);
  });
});
