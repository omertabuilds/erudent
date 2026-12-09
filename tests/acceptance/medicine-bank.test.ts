import { describe, expect, test } from "vitest";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { isValidSubtopicId } from "@/lib/medicine";

const ROOT = resolve(__dirname, "../..");
const BANK = join(ROOT, "supabase/questions/medicine-practice-v0.json");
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

function loadBank(): Draft[] {
  expect(existsSync(BANK), "medicine-practice-v0.json should exist").toBe(true);
  const data = JSON.parse(readFileSync(BANK, "utf8"));
  expect(Array.isArray(data)).toBe(true);
  return data as Draft[];
}

function runImporter(args: string[]) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.NOTION_TOKEN;
  delete env.SUPABASE_SERVICE_ROLE_KEY;
  delete env.NEXT_PUBLIC_SUPABASE_URL;
  const r = spawnSync(process.execPath, ["--import", "tsx", SCRIPT, ...args], {
    cwd: ROOT,
    env,
    encoding: "utf8",
    timeout: 50_000,
  });
  return { status: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

function tmpJson(name: string, body: string) {
  const dir = mkdtempSync(join(tmpdir(), "med-bank-"));
  const p = join(dir, name);
  writeFileSync(p, body);
  return p;
}

describe("medicine practice bank v0", () => {
  test("has exactly 60 drafts with unique ids and prompts", () => {
    const bank = loadBank();
    expect(bank).toHaveLength(60);
    const ids = bank.map((q) => q.id);
    expect(ids.every((id) => typeof id === "string" && id.length > 0)).toBe(true);
    expect(new Set(ids).size).toBe(60);
    const prompts = bank.map((q) => q.prompt);
    expect(prompts.every((p) => typeof p === "string" && p.trim().length > 0)).toBe(true);
    expect(new Set(prompts).size).toBe(60);
  });

  test("every draft is an inactive medicine question with a valid tier", () => {
    for (const q of loadBank()) {
      expect(q.active, String(q.id)).toBe(false);
      expect(q.discipline, String(q.id)).toBe("medicine");
      expect(Number.isInteger(q.tier) && (q.tier as number) >= 1 && (q.tier as number) <= 6, String(q.id)).toBe(true);
      expect(typeof q.solution, String(q.id)).toBe("string");
    }
  });

  test("choices have 4 or 5 unique non-empty options and the answer index is in range", () => {
    for (const q of loadBank()) {
      expect(Array.isArray(q.choices), String(q.id)).toBe(true);
      const choices = q.choices as unknown[];
      expect([4, 5], String(q.id)).toContain(choices.length);
      expect(choices.every((c) => typeof c === "string" && c.trim().length > 0), String(q.id)).toBe(true);
      expect(new Set(choices).size, String(q.id)).toBe(choices.length);
      expect(typeof q.answer, String(q.id)).toBe("number");
      expect(Number.isInteger(q.answer), String(q.id)).toBe(true);
      expect(q.answer as number, String(q.id)).toBeGreaterThanOrEqual(0);
      expect(q.answer as number, String(q.id)).toBeLessThan(choices.length);
    }
  });

  test("every subtopic exists in the MCAT topic tree", () => {
    for (const q of loadBank()) {
      expect(isValidSubtopicId(q.section, q.topic, q.subtopic), `${String(q.id)}: ${String(q.subtopic)}`).toBe(true);
    }
  });
});

describe("medicine bank test and docs", () => {
  test("tests/db/medicine_bank.test.ts exists and reads the bank file", () => {
    const p = join(ROOT, "tests/db/medicine_bank.test.ts");
    expect(existsSync(p)).toBe(true);
    expect(readFileSync(p, "utf8")).toContain("medicine-practice-v0.json");
  });

  test("docs/medicine-section.md documents --file usage, choices and subtopic", () => {
    const p = join(ROOT, "docs/medicine-section.md");
    expect(existsSync(p)).toBe(true);
    const md = readFileSync(p, "utf8");
    expect(md).toContain("--file");
    expect(md).toContain("medicine-practice-v0.json");
    expect(md.toLowerCase()).toContain("choices");
    expect(md.toLowerCase()).toContain("subtopic");
  });
});

describe("import-questions --file", () => {
  test("--file --dry validates the 60 drafts without any Notion or Supabase env", () => {
    const r = runImporter(["--file", BANK, "--dry"]);
    expect(r.out).not.toMatch(/Missing NOTION_TOKEN/);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toMatch(/\b60\b/);
  }, 60_000);

  test("missing file exits non-zero", () => {
    const r = runImporter(["--file", join(ROOT, "supabase/questions/does-not-exist.json"), "--dry"]);
    expect(r.out).not.toMatch(/Missing NOTION_TOKEN/);
    expect(r.status).not.toBe(0);
  }, 60_000);

  test("invalid JSON exits non-zero", () => {
    const r = runImporter(["--file", tmpJson("bad.json", "{ not json"), "--dry"]);
    expect(r.out).not.toMatch(/Missing NOTION_TOKEN/);
    expect(r.status).not.toBe(0);
  }, 60_000);

  test("empty array exits non-zero", () => {
    const r = runImporter(["--file", tmpJson("empty.json", "[]"), "--dry"]);
    expect(r.out).not.toMatch(/Missing NOTION_TOKEN/);
    expect(r.status).not.toBe(0);
  }, 60_000);

  test("a draft with an unknown subtopic or out-of-range answer exits non-zero", () => {
    const good = {
      id: "probe-good",
      discipline: "medicine",
      section: "bio-biochem",
      topic: "organ-systems",
      subtopic: "cardiovascular-system",
      tier: 2,
      prompt: "Which chamber of the heart pumps blood into the aorta?",
      choices: ["Right atrium", "Right ventricle", "Left atrium", "Left ventricle"],
      answer: 3,
      solution: "The left ventricle ejects into the aorta.",
      active: false,
    };
    const okRun = runImporter(["--file", tmpJson("ok.json", JSON.stringify([good])), "--dry"]);
    expect(okRun.status, okRun.out).toBe(0);

    const badSub = runImporter([
      "--file",
      tmpJson("badsub.json", JSON.stringify([{ ...good, id: "probe-sub", subtopic: "not-a-real-subtopic" }])),
      "--dry",
    ]);
    expect(badSub.status).not.toBe(0);

    const badAnswer = runImporter([
      "--file",
      tmpJson("badans.json", JSON.stringify([{ ...good, id: "probe-ans", answer: 4 }])),
      "--dry",
    ]);
    expect(badAnswer.status).not.toBe(0);
  }, 60_000);
});
