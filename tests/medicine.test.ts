import { afterEach, describe, expect, test, vi } from "vitest";
import {
  MCAT_SECTIONS,
  getSection,
  getSubtopic,
  getTopic,
  getTopicPath,
  isMedicineEnabled,
  isValidSubtopicId,
  isValidTopicId,
  listTopics,
} from "@/lib/medicine";

afterEach(() => {
  vi.unstubAllEnvs();
});

const KEBAB = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const BAD: unknown[] = ["", undefined, null, 7, {}, [], "__proto__", "constructor", "toString", "hasOwnProperty", "nope"];

describe("tree integrity", () => {
  test("four sections in order", () => {
    expect(MCAT_SECTIONS.map((s) => s.id)).toEqual(["bio-biochem", "chem-phys", "psych-soc", "cars"]);
  });

  test("unique kebab-case ids, non-empty labels, no empty nodes", () => {
    const ids: string[] = [];
    for (const s of MCAT_SECTIONS) {
      ids.push(s.id);
      expect(s.label.trim()).not.toBe("");
      expect(s.topics.length).toBeGreaterThan(0);
      for (const t of s.topics) {
        ids.push(t.id);
        expect(t.label.trim()).not.toBe("");
        expect(t.subtopics.length).toBeGreaterThan(0);
        for (const st of t.subtopics) {
          ids.push(st.id);
          expect(st.label.trim()).not.toBe("");
        }
      }
    }
    for (const id of ids) expect(id).toMatch(KEBAB);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("lookups", () => {
  test("each level matches only its own ids", () => {
    expect(getSection("cars")?.label).toBe("Critical Analysis and Reasoning Skills");
    expect(getTopic("biochem")?.id).toBe("biochem");
    expect(getSubtopic("enzyme-kinetics")?.id).toBe("enzyme-kinetics");
    expect(getSection("biochem")).toBeUndefined();
    expect(getTopic("cars")).toBeUndefined();
    expect(getTopic("enzyme-kinetics")).toBeUndefined();
    expect(getSubtopic("biochem")).toBeUndefined();
  });

  test("getTopicPath returns fresh id chains", () => {
    expect(getTopicPath("cars")).toEqual(["cars"]);
    expect(getTopicPath("biochem")).toEqual(["bio-biochem", "biochem"]);
    const a = getTopicPath("enzyme-kinetics")!;
    expect(a).toEqual(["bio-biochem", "biochem", "enzyme-kinetics"]);
    a.push("x");
    expect(getTopicPath("enzyme-kinetics")).toEqual(["bio-biochem", "biochem", "enzyme-kinetics"]);
  });

  test("listTopics", () => {
    expect(listTopics("cars").map((t) => t.id)).toEqual([
      "foundations-of-comprehension",
      "reasoning-within-text",
      "reasoning-beyond-text",
    ]);
    expect(listTopics("biochem")).toEqual([]);
  });

  test("bad inputs never throw", () => {
    for (const bad of BAD) {
      expect(getSection(bad)).toBeUndefined();
      expect(getTopic(bad)).toBeUndefined();
      expect(getSubtopic(bad)).toBeUndefined();
      expect(getTopicPath(bad)).toBeUndefined();
      expect(isValidTopicId(bad)).toBe(false);
      expect(isValidSubtopicId(bad, bad, bad)).toBe(false);
      expect(isValidSubtopicId("bio-biochem", "biochem", bad)).toBe(false);
      expect(listTopics(bad)).toEqual([]);
    }
  });
});

describe("validators", () => {
  test("isValidTopicId accepts topic ids only", () => {
    expect(isValidTopicId("biochem")).toBe(true);
    expect(isValidTopicId("bio-biochem")).toBe(false);
    expect(isValidTopicId("enzyme-kinetics")).toBe(false);
  });

  test("isValidSubtopicId enforces the exact hierarchy", () => {
    expect(isValidSubtopicId("bio-biochem", "biochem", "enzyme-kinetics")).toBe(true);
    expect(isValidSubtopicId("bio-biochem", "enzyme-kinetics", "biochem")).toBe(false);
    expect(isValidSubtopicId("biochem", "bio-biochem", "enzyme-kinetics")).toBe(false);
    expect(isValidSubtopicId("chem-phys", "biochem", "enzyme-kinetics")).toBe(false);
    expect(isValidSubtopicId("bio-biochem", "cell-biology", "enzyme-kinetics")).toBe(false);
    expect(isValidSubtopicId("bio-biochem", "biochem", "main-idea")).toBe(false);
  });
});

describe("isMedicineEnabled", () => {
  test("off when unset or falsy", () => {
    vi.stubEnv("NEXT_PUBLIC_FEATURE_MEDICINE", undefined);
    expect(isMedicineEnabled()).toBe(false);
    for (const v of ["", "false", "0"]) {
      vi.stubEnv("NEXT_PUBLIC_FEATURE_MEDICINE", v);
      expect(isMedicineEnabled()).toBe(false);
    }
  });

  test("on for true/1, trimmed and case-insensitive", () => {
    for (const v of ["TRUE", " true ", "True", "1"]) {
      vi.stubEnv("NEXT_PUBLIC_FEATURE_MEDICINE", v);
      expect(isMedicineEnabled()).toBe(true);
    }
  });
});
