import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";

const root = fileURLToPath(new URL("../../", import.meta.url));
const modPath = `${root}src/lib/medicine.ts`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let m: any = {};

beforeAll(async () => {
  if (existsSync(modPath)) {
    m = await import("@/lib/medicine");
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
});

const KEBAB = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const BAD: unknown[] = ["", undefined, null, 42, {}, [], "__proto__", "constructor", "toString", "hasOwnProperty", "nope-not-real"];

type Sub = { id: string; label: string };
type Topic = { id: string; label: string; subtopics: Sub[] };
type Section = { id: string; label: string; topics: Topic[] };

describe("medicine module", () => {
  test("src/lib/medicine.ts exists", () => {
    expect(existsSync(modPath)).toBe(true);
  });

  test("reads process.env.NEXT_PUBLIC_FEATURE_MEDICINE literally (so Next can inline it)", () => {
    expect(existsSync(modPath)).toBe(true);
    const src = readFileSync(modPath, "utf8");
    expect(src).toContain("process.env.NEXT_PUBLIC_FEATURE_MEDICINE");
  });
});

describe("MCAT tree integrity", () => {
  test("has the four MCAT sections in order", () => {
    expect(Array.isArray(m.MCAT_SECTIONS)).toBe(true);
    expect((m.MCAT_SECTIONS as Section[]).map((s) => s.id)).toEqual(["bio-biochem", "chem-phys", "psych-soc", "cars"]);
  });

  test("ids are unique across the whole tree, kebab-case, labels non-empty, no empty nodes", () => {
    expect(Array.isArray(m.MCAT_SECTIONS)).toBe(true);
    const ids: string[] = [];
    for (const s of m.MCAT_SECTIONS as Section[]) {
      ids.push(s.id);
      expect(s.label.trim().length).toBeGreaterThan(0);
      expect(s.topics.length).toBeGreaterThan(0);
      for (const t of s.topics) {
        ids.push(t.id);
        expect(t.label.trim().length).toBeGreaterThan(0);
        expect(t.subtopics.length).toBeGreaterThan(0);
        for (const st of t.subtopics) {
          ids.push(st.id);
          expect(st.label.trim().length).toBeGreaterThan(0);
        }
      }
    }
    for (const id of ids) expect(id).toMatch(KEBAB);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("contains bio-biochem > biochem > enzyme-kinetics", () => {
    const s = ((m.MCAT_SECTIONS ?? []) as Section[]).find((x) => x.id === "bio-biochem");
    const t = s?.topics.find((x) => x.id === "biochem");
    expect(t?.subtopics.some((x) => x.id === "enzyme-kinetics")).toBe(true);
  });
});

describe("lookups", () => {
  test("getSection/getTopic/getSubtopic match only their own level", () => {
    expect(typeof m.getSection).toBe("function");
    expect(m.getSection("cars")?.id).toBe("cars");
    expect(m.getTopic("biochem")?.id).toBe("biochem");
    expect(m.getSubtopic("enzyme-kinetics")?.id).toBe("enzyme-kinetics");
    expect(m.getSection("biochem")).toBeUndefined();
    expect(m.getTopic("bio-biochem")).toBeUndefined();
    expect(m.getTopic("enzyme-kinetics")).toBeUndefined();
    expect(m.getSubtopic("biochem")).toBeUndefined();
  });

  test("getTopicPath returns the id chain", () => {
    expect(typeof m.getTopicPath).toBe("function");
    expect(m.getTopicPath("enzyme-kinetics")).toEqual(["bio-biochem", "biochem", "enzyme-kinetics"]);
    expect(m.getTopicPath("biochem")).toEqual(["bio-biochem", "biochem"]);
    expect(m.getTopicPath("cars")).toEqual(["cars"]);
    for (const s of m.MCAT_SECTIONS as Section[])
      for (const t of s.topics)
        for (const st of t.subtopics) expect(m.getTopicPath(st.id)).toEqual([s.id, t.id, st.id]);
  });

  test("listTopics returns a section's topics and [] for unknown", () => {
    expect(typeof m.listTopics).toBe("function");
    const s = (m.MCAT_SECTIONS as Section[])[1];
    expect((m.listTopics(s.id) as Topic[]).map((t) => t.id)).toEqual(s.topics.map((t) => t.id));
    expect(m.listTopics("nope")).toEqual([]);
  });

  test("bad inputs return undefined/false/[] and never throw", () => {
    expect(typeof m.getSection).toBe("function");
    for (const bad of BAD) {
      expect(m.getSection(bad)).toBeUndefined();
      expect(m.getTopic(bad)).toBeUndefined();
      expect(m.getSubtopic(bad)).toBeUndefined();
      expect(m.getTopicPath(bad)).toBeUndefined();
      expect(m.isValidTopicId(bad)).toBe(false);
      expect(m.isValidSubtopicId(bad, bad, bad)).toBe(false);
      expect(m.listTopics(bad)).toEqual([]);
    }
  });
});

describe("validators", () => {
  test("isValidTopicId accepts topic ids only", () => {
    expect(typeof m.isValidTopicId).toBe("function");
    expect(m.isValidTopicId("biochem")).toBe(true);
    expect(m.isValidTopicId("bio-biochem")).toBe(false);
    expect(m.isValidTopicId("enzyme-kinetics")).toBe(false);
  });

  test("isValidSubtopicId enforces the exact hierarchy", () => {
    expect(typeof m.isValidSubtopicId).toBe("function");
    expect(m.isValidSubtopicId("bio-biochem", "biochem", "enzyme-kinetics")).toBe(true);
    expect(m.isValidSubtopicId("bio-biochem", "enzyme-kinetics", "biochem")).toBe(false);
    expect(m.isValidSubtopicId("chem-phys", "biochem", "enzyme-kinetics")).toBe(false);
    const sections = m.MCAT_SECTIONS as Section[];
    const otherTopic = sections[0].topics.find((t) => t.id !== "biochem") ?? sections[1].topics[0];
    const otherSection = sections.find((s) => s.topics.some((t) => t.id === otherTopic.id))!;
    expect(m.isValidSubtopicId(otherSection.id, otherTopic.id, "enzyme-kinetics")).toBe(false);
    const foreign = sections[2].topics[0].subtopics[0].id;
    expect(m.isValidSubtopicId("bio-biochem", "biochem", foreign)).toBe(false);
  });
});

describe("isMedicineEnabled", () => {
  test("is off by default and for falsy values", () => {
    expect(typeof m.isMedicineEnabled).toBe("function");
    vi.stubEnv("NEXT_PUBLIC_FEATURE_MEDICINE", undefined);
    expect(m.isMedicineEnabled()).toBe(false);
    for (const v of ["", "false", "0", "yes", "off"]) {
      vi.stubEnv("NEXT_PUBLIC_FEATURE_MEDICINE", v);
      expect(m.isMedicineEnabled()).toBe(false);
    }
  });

  test("is on for true/1, case-insensitive and trimmed, read on each call", () => {
    expect(typeof m.isMedicineEnabled).toBe("function");
    for (const v of ["true", "1", "TRUE", "True", " true "]) {
      vi.stubEnv("NEXT_PUBLIC_FEATURE_MEDICINE", v);
      expect(m.isMedicineEnabled()).toBe(true);
    }
    vi.stubEnv("NEXT_PUBLIC_FEATURE_MEDICINE", "false");
    expect(m.isMedicineEnabled()).toBe(false);
  });
});
