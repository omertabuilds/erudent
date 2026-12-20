import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isValidSubtopicId } from "@/lib/medicine";

// No database: checks the medicine-practice-v0.json drafts against the MCAT tree before they're imported.

type Draft = {
  id: string;
  section: string;
  topic: string;
  subtopic: string;
  choices: string[];
  answer: number;
  active: boolean;
};

const BANK = join(resolve(__dirname, "../.."), "supabase/questions/medicine-practice-v0.json");
const bank = JSON.parse(readFileSync(BANK, "utf8")) as Draft[];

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

  test("isValidSubtopicId rejects an unknown subtopic id", () => {
    expect(isValidSubtopicId("bio-biochem", "organ-systems", "not-a-real-subtopic")).toBe(false);
  });
});
