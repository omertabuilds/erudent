import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

// Re-verification of the medicine bank: every surviving item carries a verified date,
// and docs/medicine-section.md logs each fixed or dropped id with counts that add up.

const ROOT = resolve(__dirname, "../..");
const ORIGINAL_COUNT = 60;

const loadBank = () =>
  JSON.parse(readFileSync(join(ROOT, "supabase/questions/medicine-practice-v0.json"), "utf8")) as Record<string, unknown>[];
const loadDoc = () => readFileSync(join(ROOT, "docs/medicine-section.md"), "utf8");

function isIsoDate(v: unknown) {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

function logSection(md: string) {
  const start = md.search(/^## Verification log\s*$/m);
  if (start < 0) return null;
  const rest = md.slice(start + 1);
  const end = rest.search(/^## /m);
  return end < 0 ? rest : rest.slice(0, end);
}

function logRows(section: string) {
  return section
    .split("\n")
    .filter((l) => l.trim().startsWith("|"))
    .map((l) =>
      l
        .trim()
        .replace(/^\|/, "")
        .replace(/\|$/, "")
        .split("|")
        .map((c) => c.trim().replace(/`/g, "")),
    )
    .filter((cells) => cells[0].toLowerCase() !== "id" && !/^:?-{3,}:?$/.test(cells[0]));
}

describe("medicine bank verification", () => {
  test("every question carries a verified ISO date marker", () => {
    const bank = loadBank();
    expect(bank.length).toBeGreaterThan(0);
    for (const q of bank) expect(isIsoDate(q.verified), String(q.id)).toBe(true);
  });

  test("the date check itself rejects missing, empty and non-string markers", () => {
    expect(isIsoDate(undefined)).toBe(false);
    expect(isIsoDate("")).toBe(false);
    expect(isIsoDate(20261220)).toBe(false);
    expect(isIsoDate("2026-13-40")).toBe(false);
    expect(isIsoDate("2026-12-20")).toBe(true);
  });

  test("the JSON format table documents verified", () => {
    expect(loadDoc()).toMatch(/^\|\s*`verified`\s*\|/m);
  });

  test("the verification log has counts that match its rows and the bank", () => {
    const section = logSection(loadDoc());
    expect(section, "docs/medicine-section.md needs a '## Verification log' section").not.toBeNull();
    const s = section as string;
    const checked = s.match(/Checked:\s*(\d+)/i);
    const fixed = s.match(/Fixed:\s*(\d+)/i);
    const dropped = s.match(/Dropped:\s*(\d+)/i);
    expect(checked && fixed && dropped, "counts line 'Checked: n · Fixed: n · Dropped: n'").toBeTruthy();
    expect(Number(checked![1])).toBe(ORIGINAL_COUNT);

    const bank = loadBank();
    const ids = new Set(bank.map((q) => String(q.id)));
    expect(Number(dropped![1])).toBe(ORIGINAL_COUNT - bank.length);

    const rows = logRows(s);
    for (const [id, action, reason] of rows) {
      expect(["fixed", "dropped"], `action for ${id}`).toContain((action ?? "").toLowerCase());
      expect((reason ?? "").length, `reason for ${id}`).toBeGreaterThan(0);
      if (action.toLowerCase() === "fixed") expect(ids.has(id), `fixed id ${id} should still be in the bank`).toBe(true);
      else expect(ids.has(id), `dropped id ${id} should be gone from the bank`).toBe(false);
    }
    expect(rows.filter((r) => r[1].toLowerCase() === "fixed")).toHaveLength(Number(fixed![1]));
    expect(rows.filter((r) => r[1].toLowerCase() === "dropped")).toHaveLength(Number(dropped![1]));
  });

  test("the bank unit test checks the verified marker", () => {
    expect(readFileSync(join(ROOT, "tests/db/medicine_bank.test.ts"), "utf8")).toContain("verified");
  });
});
