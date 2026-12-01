import type { SprintPreset, SprintRunStatus } from "@/lib/erudent";
import type { EloPoint } from "@/lib/profile";
import type { SprintHistoryRun, SprintStats } from "@/lib/sprint-client";

/** Formatting for the Sprint history screen. Pure. */

const MAX_POINTS = 50; // TREND_RUNS in sprint-client.ts

const num = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 1 });
const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** The newest verified standard runs as chart points, oldest first. */
export function scoreSeries(runs: SprintHistoryRun[]): EloPoint[] {
  return runs
    .filter((r) => r.status === "verified" && r.preset === "zetamac")
    .reverse() // runs come newest first, so ties keep their order
    .sort((a, b) => Date.parse(a.date) - Date.parse(b.date))
    .slice(-MAX_POINTS)
    .map((r) => ({ elo: r.score, at: r.date }));
}

const STATUS: Record<SprintRunStatus, string> = {
  verified: "Verified",
  rejected: "Unverified",
  expired: "Expired",
  pending: "Pending",
};
export const statusLabel = (status: SprintRunStatus) => STATUS[status];

const PRESET: Record<SprintPreset, string> = { zetamac: "Standard", custom: "Custom" };
export const presetLabel = (preset: SprintPreset) => PRESET[preset];

/** The score, or a dash for a run that never got one. */
export function scoreLabel({ status, score }: SprintHistoryRun): string {
  return status === "pending" || status === "expired" ? "—" : num(score);
}

/** "30 Nov 2026", in UTC. */
export const runDate = (iso: string) => day.format(new Date(iso));

export function statTiles({ pb, last10Avg, total }: SprintStats): { k: string; v: string }[] {
  return [
    { k: "Personal best", v: pb === null ? "—" : num(pb) },
    { k: "Last 10 average", v: last10Avg === null ? "—" : num(last10Avg) },
    { k: "Verified runs", v: num(total) },
  ];
}
