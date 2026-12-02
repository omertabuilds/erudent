import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { DEFAULT_SPRINT_SETTINGS, type SprintSettings } from "@/lib/sprint";
import type { SprintDraft } from "@/lib/sprint-prefs";

const custom: SprintSettings = { durationSec: 45, ops: { mul: { aMin: 3, aMax: 9, bMin: 4, bMax: 20 } } };

let p: typeof import("@/lib/sprint-prefs");

// A fresh module each time: it holds the values storage refused.
beforeEach(async () => {
  vi.resetModules();
  p = await import("@/lib/sprint-prefs");
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function stubStorage() {
  const data = new Map<string, string>();
  const state = { blocked: false };
  const guard = () => {
    if (state.blocked) throw new Error("blocked");
  };
  vi.stubGlobal("localStorage", {
    getItem(k: string) {
      guard();
      return data.get(k) ?? null;
    },
    setItem(k: string, v: string) {
      guard();
      data.set(k, v);
    },
  });
  return { data, state };
}

describe("parsing", () => {
  test("preset is exact", () => {
    expect(p.parsePreset("custom")).toBe("custom");
    for (const v of ["zetamac", "CUSTOM", " custom", ["custom"], null, undefined, 1]) expect(p.parsePreset(v)).toBe("zetamac");
  });

  test("settings are cleaned, or null", () => {
    expect(p.parseCustomSettings(JSON.stringify({ ...custom, extra: 1 }))).toEqual(custom);
    for (const bad of [null, "", "{", "1", '{"durationSec":60,"ops":{}}']) expect(p.parseCustomSettings(bad)).toBeNull();
  });

  test("pace defaults to PB", () => {
    for (const ok of ["pb", "avg10", "off"]) expect(p.parsePaceChoice(ok)).toBe(ok);
    for (const bad of [null, "", "OFF"]) expect(p.parsePaceChoice(bad)).toBe("pb");
  });
});

describe("storage", () => {
  test("settings are clean JSON, pace a bare string", () => {
    const { data } = stubStorage();
    p.saveCustomSettings({ ...custom, extra: 1 } as SprintSettings);
    p.savePaceChoice("off");
    expect(JSON.parse(data.get(p.SPRINT_SETTINGS_KEY)!)).toEqual(custom);
    expect(data.get(p.SPRINT_PACE_KEY)).toBe("off");
  });

  test("invalid settings throw and store nothing", () => {
    const { data } = stubStorage();
    expect(() => p.saveCustomSettings({ ...custom, durationSec: 1 })).toThrow();
    expect(data.size).toBe(0);
  });

  test("blocked: choices hold until reload", () => {
    const { state } = stubStorage();
    state.blocked = true;
    expect(p.readCustomSettings()).toBeNull();
    expect(p.readPaceChoice()).toBe("pb");
    p.saveCustomSettings(custom);
    p.savePaceChoice("avg10");
    expect(p.readCustomSettings()).toEqual(custom);
    expect(p.readPaceChoice()).toBe("avg10");
  });

  test("a later save that works replaces the held value", () => {
    const { data, state } = stubStorage();
    state.blocked = true;
    p.savePaceChoice("avg10");
    state.blocked = false;
    p.savePaceChoice("off");
    expect(p.readPaceChoice()).toBe("off");
    data.set(p.SPRINT_PACE_KEY, "pb");
    expect(p.readPaceChoice()).toBe("pb");
  });
});

describe("the run to start", () => {
  test("custom has no PB pace", () => {
    expect(p.resolveSprintRun("custom", custom, "pb")).toEqual({ preset: "custom", settings: custom, against: null });
    expect(p.resolveSprintRun("custom", custom, "avg10").against).toBe("avg10");
  });

  test("standard has no settings key", () => {
    expect(p.resolveSprintRun("zetamac", custom, "off")).toStrictEqual({ preset: "zetamac", against: null });
  });

  test("custom without settings is the standard run", () => {
    expect(p.resolveSprintRun("custom", null, "pb")).toStrictEqual({ preset: "zetamac", against: "pb" });
  });
});

describe("drafts", () => {
  const draft = (change: Partial<SprintDraft["ops"]["mul"]> = {}, durationSec = "45"): SprintDraft => {
    const d = p.toDraft(custom);
    return { durationSec, ops: { ...d.ops, mul: { ...d.ops.mul, ...change } } };
  };

  test("an operation that's off keeps the default ranges", () => {
    expect(p.toDraft(custom).ops.div).toEqual({ on: false, aMin: "2", aMax: "12", bMin: "2", bMax: "100" });
    expect(p.parseDraft(p.toDraft(DEFAULT_SPRINT_SETTINGS))).toEqual({ settings: DEFAULT_SPRINT_SETTINGS });
  });

  test("spaces are trimmed and ranges that are off ignored", () => {
    const d = draft({ aMin: " 3 " }, " 45 ");
    d.ops.add = { on: false, aMin: "", aMax: "x", bMin: "", bMax: "" };
    expect(p.parseDraft(d)).toEqual({ settings: custom });
  });

  test("errors are plain sentences", () => {
    for (const s of ["", " ", "29", "601", "45.0", "1e2", "-60", "0x40"]) {
      expect(p.parseDraft(draft({}, s))).toEqual({ error: "Duration must be a whole number from 30 to 600 seconds." });
    }
    for (const s of ["", "+3", "1.5", "1000001"]) {
      expect(p.parseDraft(draft({ aMin: s }))).toEqual({
        error: "Multiply: first number min must be a whole number from 0 to 1000000.",
      });
    }
    expect(p.parseDraft(draft({ bMin: "21" }))).toEqual({
      error: "Multiply: second number min can't be above second number max.",
    });
    expect(p.parseDraft(draft({ on: false }))).toEqual({ error: "Enable at least one operation." });
    const d = draft();
    d.ops.div = { ...d.ops.div, on: true, aMin: "0" };
    expect(p.parseDraft(d)).toEqual({ error: "Divide: first number min must be at least 1." });
  });
});
