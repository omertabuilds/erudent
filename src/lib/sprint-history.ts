/** What the Sprint history screen lists, and in which order. Pure: no DOM, clock or React. */
import type { SprintRun } from "@/lib/erudent";

export type SprintHistoryRun = Pick<
  SprintRun,
  "id" | "score" | "preset" | "duration_sec" | "started_at" | "ended_at" | "status" | "reject_reason"
>;

/** When a run counts as having happened: its end, or its start while it has none (pending and older rows). */
export const runTime = (run: Pick<SprintHistoryRun, "started_at" | "ended_at">) => run.ended_at ?? run.started_at;

/** A sorted copy. Times are parsed because their offsets vary; ties go by id, descending. */
export function newestFirst<T extends Pick<SprintHistoryRun, "id" | "started_at" | "ended_at">>(
  runs: readonly T[],
): T[] {
  return [...runs].sort((a, b) => {
    const byTime = Date.parse(runTime(b)) - Date.parse(runTime(a));
    if (byTime !== 0) return byTime;
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
  });
}
