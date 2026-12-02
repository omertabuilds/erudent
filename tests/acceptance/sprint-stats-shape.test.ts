import { describe, expect, test, vi } from "vitest";
import { sprintStats } from "@/lib/sprint-client";

type Sb = Parameters<typeof sprintStats>[0];
const pb = { score: 40, runId: "00000000-0000-4000-8000-000000000001", date: "2026-11-30T08:00:00+00:00" };

function fake(result: unknown) {
  const rpc = vi.fn(async (...args: unknown[]) => {
    void args;
    return result;
  });
  return { rpc, sb: { rpc } as unknown as Sb };
}

describe("sprintStats with the real RPC shape", () => {
  test("asks for the zetamac preset", async () => {
    const { rpc, sb } = fake({ data: { pb, last10Avg: 35.5 }, error: null });
    await sprintStats(sb, "zetamac");
    expect(rpc.mock.calls).toEqual([["sprint_stats", { p_preset: "zetamac" }]]);
  });

  test("pb is the score of the best run", async () => {
    const { sb } = fake({ data: { pb, last10Avg: 35.5, total: 12 }, error: null });
    expect(await sprintStats(sb, "zetamac")).toEqual({ pb: 40, last10Avg: 35.5 });
    const zero = fake({ data: { pb: { ...pb, score: 0 }, last10Avg: 0 }, error: null });
    expect(await sprintStats(zero.sb, "zetamac")).toEqual({ pb: 0, last10Avg: 0 });
  });

  test("no best run, or a bad score, is null and keeps the average", async () => {
    for (const bad of [null, undefined, {}, { ...pb, score: "40" }, { ...pb, score: -1 }, { ...pb, score: NaN }]) {
      const { sb } = fake({ data: { pb: bad, last10Avg: 3 }, error: null });
      expect(await sprintStats(sb, "zetamac")).toEqual({ pb: null, last10Avg: 3 });
    }
  });

  test("never throws", async () => {
    expect(await sprintStats(fake({ data: { pb, last10Avg: 1 }, error: new Error("x") }).sb, "zetamac")).toBeNull();
    expect(await sprintStats(fake({ data: null, error: null }).sb, "zetamac")).toBeNull();
    const offline = { rpc: () => Promise.reject(new Error("offline")) } as unknown as Sb;
    expect(await sprintStats(offline, "zetamac")).toBeNull();
  });
});
