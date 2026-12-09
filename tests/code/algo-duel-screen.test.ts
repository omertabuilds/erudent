import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Algo Duel screen (T-68, minimal): hidden behind the code flag, paste blocked, design tokens only.

const src = (p: string) => readFileSync(join(__dirname, "../../src", p), "utf8");
const PAGES = ["app/code/page.tsx", "app/code/duel/[id]/page.tsx"];
const COMPONENTS = ["components/code/AlgoDuelLobby.tsx", "components/code/AlgoDuelRoom.tsx"];

describe("algo duel screen", () => {
  test.each(PAGES)("%s 404s unless the code flag is on", (p) => {
    const s = src(p);
    expect(s).toMatch(/if \(!algoDuelVisible\(\)\) notFound\(\);/);
    // the gate comes before anything else runs
    expect(s.indexOf("notFound()")).toBeLessThan(s.indexOf("requirePlayer("));
  });

  test("the editor blocks paste and drop (Modes 1–2: no pasting)", () => {
    const s = src("components/code/AlgoDuelRoom.tsx");
    expect(s).toMatch(/onPaste=\{\(e\) => \{\s*e\.preventDefault\(\)/);
    expect(s).toMatch(/onDrop=\{\(e\) => e\.preventDefault\(\)\}/);
  });

  test.each(COMPONENTS)("%s only uses colours the existing duel screens use", (p) => {
    const hexes = src(p).match(/#[0-9a-fA-F]{3,8}\b/g) ?? [];
    const existing = src("components/MatchRoom.tsx") + src("components/Lobby.tsx");
    for (const h of hexes) expect(existing).toContain(h);
  });

  test("the browser never sees hidden tests: the screen only reads get_code_duel", () => {
    const s = COMPONENTS.map(src).join("\n");
    expect(s).not.toMatch(/code_problem_tests|code_judge_|\.from\(/);
  });
});
