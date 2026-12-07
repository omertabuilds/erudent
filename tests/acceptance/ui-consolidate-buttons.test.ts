import { describe, expect, test } from "vitest";
import * as ui from "@/components/ui";

// Definition of done: one button pair + one card in ui.ts, tokens only, legacy names kept.

const mod = ui as unknown as Record<string, unknown>;

const LEGACY = [
  "secondary",
  "quiet",
  "caption",
  "authLabel",
  "authTitle",
  "authField",
  "authPrimary",
  "authNote",
  "authError",
];
const NEW = ["button", "buttonPrimary", "buttonSecondary", "card"];

function str(name: string): string {
  const v = mod[name];
  return typeof v === "string" ? v : "";
}
function classes(name: string): string[] {
  return str(name).split(/\s+/).filter(Boolean);
}
function missing(sub: string, sup: string): string[] {
  const s = new Set(classes(sup));
  return classes(sub).filter((c) => !s.has(c));
}

const LEGACY_ALIAS = /(^|[\s:])(?:bg|text|border|outline|ring|placeholder:text)-(?:ink|ink-muted|rule|paper|sunken|hairline|on-ink|pencil)(?![\w-])/;

describe("src/components/ui.ts", () => {
  test("every legacy export still exists as a non-empty string", () => {
    for (const name of LEGACY) {
      expect(typeof mod[name], name).toBe("string");
      expect(str(name).trim().length, name).toBeGreaterThan(0);
    }
  });

  test("exports one shared button base, a primary/secondary pair and a card", () => {
    for (const name of NEW) {
      expect(typeof mod[name], name).toBe("string");
      expect(str(name).trim().length, name).toBeGreaterThan(0);
    }
  });

  test("primary and secondary share the base geometry", () => {
    expect(classes("button").length).toBeGreaterThan(0);
    expect(missing("button", "buttonPrimary")).toEqual([]);
    expect(missing("button", "buttonSecondary")).toEqual([]);
    expect(classes("button")).toContain("h-11");
  });

  test("legacy button names are built from the pair", () => {
    expect(classes("buttonPrimary").length).toBeGreaterThan(0);
    expect(missing("buttonPrimary", "authPrimary")).toEqual([]);
    expect(classes("authPrimary")).toContain("w-full");
    expect(classes("buttonSecondary").length).toBeGreaterThan(0);
    expect(missing("buttonSecondary", "secondary")).toEqual([]);
  });

  test("buttons define hover, focus-visible and disabled states", () => {
    for (const name of ["buttonPrimary", "buttonSecondary"]) {
      const cs = classes(name);
      expect(cs.some((c) => c.startsWith("hover:")), `${name} hover`).toBe(true);
      expect(cs.some((c) => c.startsWith("focus-visible:")), `${name} focus-visible`).toBe(true);
      expect(cs.some((c) => c.startsWith("disabled:")), `${name} disabled`).toBe(true);
    }
  });

  test("primary uses the text fill, card uses raised surface and line border", () => {
    expect(classes("buttonPrimary")).toContain("bg-text");
    expect(classes("buttonPrimary")).toContain("text-bg");
    expect(classes("card")).toContain("bg-surface-raised");
    expect(classes("card")).toContain("border-line");
  });

  test("no raw hex colours in any export", () => {
    for (const name of [...LEGACY, ...NEW]) {
      expect(str(name), name).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    }
  });

  test("button, card and field strings use system tokens, not legacy aliases", () => {
    for (const name of ["button", "buttonPrimary", "buttonSecondary", "card", "secondary", "quiet", "authPrimary", "authField"]) {
      expect(str(name), name).not.toMatch(LEGACY_ALIAS);
    }
  });

  test("non-button text styles are unchanged", () => {
    expect(str("caption")).toBe("text-[13px] leading-[18px] text-ink-muted");
    expect(str("authNote")).toBe("text-[13px] leading-[18px] text-text-muted");
    expect(str("authError")).toBe("text-[14px] leading-5 font-medium text-accent-text");
  });
});
