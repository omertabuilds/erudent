import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  DIFFICULTY_TIERS,
  MEDICINE_LINKS,
  MEDICINE_TOPICS,
  MEDICINE_TREE,
  medicineQuestionProblems,
  toQuestionRow,
  type MedicineQuestionFile,
} from "@/lib/medicine";
import { TOPICS, topicStats } from "@/lib/mastery";
import { DISCIPLINES } from "@/lib/disciplines";

const BANK = join(__dirname, "../supabase/questions/medicine-practice-v0.json");
const bank = JSON.parse(readFileSync(BANK, "utf8")) as { discipline: string; questions: MedicineQuestionFile[] };
const good = bank.questions[0];

describe("medicine topic tree", () => {
  test("is the MCAT / pre-med set, each with subtopics", () => {
    expect(MEDICINE_TOPICS).toEqual([
      "Biochemistry",
      "Cell & Molecular Biology",
      "Physiology",
      "Anatomy",
      "Pharmacology",
      "Microbiology",
      "Genetics",
      "Biostatistics & Epidemiology",
      "Psychology & Sociology",
    ]);
    for (const subs of Object.values(MEDICINE_TREE)) expect(subs.length).toBeGreaterThanOrEqual(4);
  });

  test("no topic name collides with math (get_mastery groups by name)", () => {
    const math = new Set(TOPICS.map((t) => t.toLowerCase()));
    for (const t of MEDICINE_TOPICS) expect(math.has(t.toLowerCase())).toBe(false);
  });

  test("links join real topics", () => {
    for (const [a, b] of MEDICINE_LINKS) {
      expect(MEDICINE_TOPICS).toContain(a);
      expect(MEDICINE_TOPICS).toContain(b);
    }
  });

  test("mastery stats work on the medicine map", () => {
    const stats = topicStats(
      [
        { topic: "Genetics", tier: 2, attempted: 4, correct: 3 },
        { topic: "Algebra", tier: 1, attempted: 9, correct: 9 }, // math: not on this map
      ],
      MEDICINE_TOPICS,
    );
    expect(stats.map((s) => s.name)).toEqual(MEDICINE_TOPICS);
    expect(stats.find((s) => s.name === "Genetics")!.answers).toBe(4);
    expect(stats.reduce((n, s) => n + s.answers, 0)).toBe(4);
  });

  test("medicine is a discipline", () => {
    expect(DISCIPLINES.map((d) => d.id)).toContain("medicine");
  });
});

describe("medicine practice bank v0", () => {
  test("has 60 valid questions with unique IDs", () => {
    expect(bank.discipline).toBe("medicine");
    expect(bank.questions).toHaveLength(60);
    expect(new Set(bank.questions.map((q) => q.ID)).size).toBe(60);
    for (const q of bank.questions) expect(medicineQuestionProblems(q), q.ID).toEqual([]);
  });

  test("covers every topic, with Easy, Medium and Hard", () => {
    for (const t of MEDICINE_TOPICS) expect(bank.questions.filter((q) => q.Topic === t).length, t).toBeGreaterThanOrEqual(5);
    for (const d of Object.keys(DIFFICULTY_TIERS)) expect(bank.questions.some((q) => q.Difficulty === d)).toBe(true);
  });

  test("is all practice-only drafts", () => {
    for (const q of bank.questions) {
      expect(q.Pool).toBe("practice");
      expect(q.Status).toBe("Draft");
    }
  });

  test("answer letters are spread out", () => {
    const counts = new Map<string, number>();
    for (const q of bank.questions) counts.set(q.Answer, (counts.get(q.Answer) ?? 0) + 1);
    for (const n of counts.values()) expect(n).toBeLessThanOrEqual(20);
  });
});

describe("question format checks", () => {
  const bad = (patch: Partial<MedicineQuestionFile>) => medicineQuestionProblems({ ...good, ...patch });

  test("catch broken questions", () => {
    expect(bad({ Choices: ["a", "b", "c"] })).toContain("needs 4–5 choices");
    expect(bad({ Choices: ["a", "b", "c", "a"], Answer: "A" })).toContain("duplicate choices");
    expect(bad({ Answer: "F" }).some((p) => p.startsWith("answer"))).toBe(true);
    expect(bad({ Choices: ["a", "b", "c", "d"], Answer: "E" }).some((p) => p.startsWith("answer"))).toBe(true);
    expect(bad({ Choices: ["a", "b", "c", "None of the above"], Answer: "A" })).toContain("no all/none of the above (single best answer)");
    expect(bad({ Topic: "Astrology" })).toContain('unknown topic "Astrology"');
    expect(bad({ Subtopic: "Renal" }).some((p) => p.startsWith("subtopic"))).toBe(true);
    expect(bad({ Difficulty: "Easy", Tier: 5 }).some((p) => p.startsWith("tier 5"))).toBe(true);
    expect(bad({ Pool: "ranked" }).some((p) => p.includes("practice-only"))).toBe(true);
    expect(bad({ Question: "word ".repeat(91) }).some((p) => p.includes("max 90"))).toBe(true);
    expect(bad({ Reference: " " })).toContain("no reference");
  });

  test("rows store the 1-based answer index, practice pool, and drafts inactive", () => {
    const row = toQuestionRow({ ...good, Choices: ["w", "x", "y", "z"], Answer: "C" });
    expect(row).toMatchObject({ answer: "3", pool: "practice", discipline: "medicine", active: false, notion_id: `file:${good.ID}` });
    expect(row.solution).toContain("Source: ");
    expect(toQuestionRow({ ...good, Status: "Approved" }).active).toBe(true);
  });
});
