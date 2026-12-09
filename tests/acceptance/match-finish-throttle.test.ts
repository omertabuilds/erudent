import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

// MatchRoom: once time is up, finish_match is called at most once per second.
// No DOM test environment exists in this repo, so this checks the component source.

const source = readFileSync(join(__dirname, "../../src/components/MatchRoom.tsx"), "utf8")
  .replace(/\r\n/g, "\n")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/(^|[^:])\/\/.*$/gm, "$1");

/** The useEffect that calls api.finishMatch, from `useEffect(` through its dependency array. */
function finishEffect() {
  const call = source.indexOf("api.finishMatch(");
  expect(call).toBeGreaterThan(-1);
  const start = source.lastIndexOf("useEffect(", call);
  expect(start).toBeGreaterThan(-1);
  const end = source.indexOf("]);", call);
  expect(end).toBeGreaterThan(call);
  return source.slice(start, end + 3);
}

function timestampRef(): string | null {
  for (const m of source.matchAll(/const\s+(\w+)\s*=\s*useRef(?:<number>)?\(\s*0\s*\)/g)) {
    if (m[1] !== "finishing") return m[1];
  }
  return null;
}

function numberValue(token: string): number | null {
  if (/^[\d_]+$/.test(token)) return Number(token.replace(/_/g, ""));
  const m = source.match(new RegExp(`const\\s+${token}\\s*=\\s*([\\d_]+)\\s*;`));
  return m ? Number(m[1].replace(/_/g, "")) : null;
}

describe("MatchRoom finish_match throttle", () => {
  test("keeps the last call time in a numeric ref", () => {
    expect(timestampRef()).not.toBeNull();
  });

  test("only calls finishMatch when at least 1000 ms of Date.now() have passed since the last call", () => {
    const ref = timestampRef();
    expect(ref).not.toBeNull();
    const effect = finishEffect();
    const check = effect.match(new RegExp(`Date\\.now\\(\\)\\s*-\\s*${ref}\\.current\\s*>=?\\s*(\\w+)`));
    expect(check).not.toBeNull();
    expect(numberValue(check![1])).toBe(1000);
  });

  test("stamps the time before calling finishMatch", () => {
    const ref = timestampRef();
    expect(ref).not.toBeNull();
    const effect = finishEffect();
    const stamp = effect.search(new RegExp(`${ref}\\.current\\s*=\\s*Date\\.now\\(\\)`));
    expect(stamp).toBeGreaterThan(-1);
    expect(stamp).toBeLessThan(effect.indexOf("api.finishMatch("));
  });

  test("keeps the in-flight guard, its finally, and the clock tick that drives retries", () => {
    const effect = finishEffect();
    expect(effect).toMatch(/!finishing\.current/);
    expect(effect).toMatch(/finishing\.current\s*=\s*true/);
    expect(effect).toMatch(/\.finally\(\s*\(\)\s*=>\s*\{?\s*finishing\.current\s*=\s*false/);
    const deps = effect.slice(effect.lastIndexOf("["));
    expect(deps).toMatch(/\bserverNow\b/);
    expect(deps).toMatch(/\bmatchId\b/);
  });
});
