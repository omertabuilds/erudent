import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, test, vi } from "vitest";
import { sprintHistory, sprintHistoryStats } from "@/lib/sprint-client";
import { newestFirst } from "@/lib/sprint-history";

const run = (id: string, started_at: string, ended_at: string | null = null) => ({ id, started_at, ended_at });

describe("newestFirst", () => {
  test("ties go by id, descending, even when the offsets differ", () => {
    const runs = [
      run("a", "2026-11-30T10:00:00+00:00"),
      run("c", "2026-11-30T09:00:00+00:00", "2026-11-30T10:00:00Z"),
      run("b", "2026-11-30T15:00:00+05:00"),
    ];
    expect(newestFirst(runs).map((r) => r.id)).toEqual(["c", "b", "a"]);
    expect(newestFirst([...runs].reverse()).map((r) => r.id)).toEqual(["c", "b", "a"]);
  });

  test("compares times, not strings", () => {
    const runs = [run("later-text", "2026-11-30T23:00:00+05:00"), run("later-time", "2026-11-30T20:00:00+00:00")];
    expect(newestFirst(runs).map((r) => r.id)).toEqual(["later-time", "later-text"]);
  });

  test("never changes its input", () => {
    const runs = Object.freeze([run("a", "2026-11-29T10:00:00Z"), run("b", "2026-11-30T10:00:00Z")]);
    expect(newestFirst(runs).map((r) => r.id)).toEqual(["b", "a"]);
    expect(runs.map((r) => r.id)).toEqual(["a", "b"]);
  });
});

describe("sprintHistoryStats", () => {
  const stats = (data: unknown) =>
    sprintHistoryStats({ rpc: async () => ({ data, error: null }) } as unknown as SupabaseClient);

  test.each([NaN, Infinity, -1, "12", true, null, undefined, {}])("%s is not a stat", async (bad) => {
    expect(await stats({ pb: bad, last10Avg: bad, total: bad })).toEqual({ pb: null, last10Avg: null, total: null });
  });

  test("zero is a stat", async () => {
    expect(await stats({ pb: 0, last10Avg: 0, total: 0 })).toEqual({ pb: 0, last10Avg: 0, total: 0 });
  });

  test.each([[[]], ["text"], [12], [undefined]])("%j is not a result", async (data) => {
    expect(await stats(data)).toBeNull();
  });
});

describe("sprintHistory", () => {
  function fake(result: unknown) {
    const query = { select: vi.fn(), order: vi.fn(), limit: vi.fn(async () => result) };
    query.select.mockReturnValue(query);
    query.order.mockReturnValue(query);
    const from = vi.fn(() => query);
    return { sb: { from } as unknown as SupabaseClient, from, query };
  }

  test("reads the newest 50 runs, and only the columns shown", async () => {
    const { sb, from, query } = fake({ data: [], error: null });
    expect(await sprintHistory(sb)).toEqual([]);
    expect(from).toHaveBeenCalledWith("sprint_runs");
    expect(query.select.mock.calls[0][0]).not.toMatch(/keylog|seed|client_meta|\*/);
    expect(query.order.mock.calls).toEqual([
      ["started_at", { ascending: false }],
      ["id", { ascending: false }],
    ]);
    expect(query.limit).toHaveBeenCalledWith(50);
  });

  test("throws on an error", async () => {
    const { sb } = fake({ data: null, error: { message: "denied" } });
    await expect(sprintHistory(sb)).rejects.toThrow("denied");
  });
});
