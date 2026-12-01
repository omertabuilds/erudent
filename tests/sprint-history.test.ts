import { describe, expect, test } from "vitest";
import { TREND_RUNS, type SprintHistoryRun } from "@/lib/sprint-client";
import { presetLabel, runDate, scoreLabel, scoreSeries, statTiles, statusLabel } from "@/lib/sprint-history";

const make = (minute: number, over: Partial<SprintHistoryRun> = {}): SprintHistoryRun => ({
  id: `run-${minute}`,
  date: new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString(),
  score: 100 + minute,
  preset: "zetamac",
  status: "verified",
  ...over,
});

describe("scoreSeries", () => {
  test("leaves out custom and unverified runs", () => {
    const runs = [
      make(5),
      make(4, { preset: "custom" }),
      make(3, { status: "pending" }),
      make(2, { status: "rejected" }),
      make(1, { status: "expired" }),
    ];
    expect(scoreSeries(runs)).toEqual([{ elo: 105, at: runs[0].date }]);
  });

  test("sorts oldest first whatever the input order, without changing it", () => {
    const runs = [make(2), make(3), make(1)];
    const copy = structuredClone(runs);
    expect(scoreSeries(runs).map((p) => p.elo)).toEqual([101, 102, 103]);
    expect(runs).toEqual(copy);
  });

  test("runs at the same moment keep their newest-first order, flipped", () => {
    const date = make(0).date;
    const runs = [make(9, { date }), make(8, { date })];
    expect(scoreSeries(runs).map((p) => p.elo)).toEqual([108, 109]);
  });

  test("keeps as many runs as the trend loads, dropping the oldest", () => {
    const series = scoreSeries(Array.from({ length: TREND_RUNS + 3 }, (_, i) => make(i)));
    expect(series).toHaveLength(TREND_RUNS);
    expect(series[0].elo).toBe(103);
  });
});

describe("labels", () => {
  test("status and preset", () => {
    expect(statusLabel("rejected")).toBe("Unverified");
    expect(statusLabel("verified")).toBe("Verified");
    expect(statusLabel("expired")).toBe("Expired");
    expect(statusLabel("pending")).toBe("Pending");
    expect(presetLabel("zetamac")).toBe("Standard");
    expect(presetLabel("custom")).toBe("Custom");
  });

  test("score: a dash until scored, grouped thousands after", () => {
    expect(scoreLabel(make(0, { score: 1234 }))).toBe("1,234");
    expect(scoreLabel(make(0, { score: 0, status: "rejected" }))).toBe("0");
    expect(scoreLabel(make(0, { status: "pending" }))).toBe("—");
    expect(scoreLabel(make(0, { status: "expired" }))).toBe("—");
  });

  test("date is UTC", () => {
    expect(runDate("2026-03-01T00:30:00+02:00")).toBe("28 Feb 2026");
  });
});

describe("statTiles", () => {
  test("nulls are dashes, zero is a number", () => {
    expect(statTiles({ pb: null, last10Avg: null, total: 0 })).toEqual([
      { k: "Personal best", v: "—" },
      { k: "Last 10 average", v: "—" },
      { k: "Verified runs", v: "0" },
    ]);
    expect(statTiles({ pb: 0, last10Avg: 0, total: 1 }).map((t) => t.v)).toEqual(["0", "0", "1"]);
  });

  test("at most one decimal, and none for a whole average", () => {
    const avg = (n: number) => statTiles({ pb: 1, last10Avg: n, total: 1 })[1].v;
    expect(avg(40)).toBe("40");
    expect(avg(40.26)).toBe("40.3");
  });
});
