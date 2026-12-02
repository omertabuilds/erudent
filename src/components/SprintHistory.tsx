import type { SprintPreset, SprintRunStatus } from "@/lib/erudent";
import { timeAgo, timeAgoLong } from "@/lib/profile";
import type { SprintHistoryStats } from "@/lib/sprint-client";
import { newestFirst, runTime, type SprintHistoryRun } from "@/lib/sprint-history";
import { rejectReason } from "@/lib/sprint-results";
import { caption } from "@/components/ui";

const STATUS_WORD: Record<SprintRunStatus, string> = {
  verified: "Verified",
  rejected: "Unverified",
  pending: "Being checked",
  expired: "Expired",
};
const PRESET_LABEL: Record<SprintPreset, string> = { zetamac: "Standard", custom: "Custom" };

const value = "text-[19px] leading-[29px] font-semibold tabular-nums";

function Stats({ stats }: { stats: SprintHistoryStats }) {
  const items = [
    { label: "PB", n: stats.pb },
    { label: "Last 10 avg", n: stats.last10Avg === null ? null : Math.round(stats.last10Avg * 10) / 10 },
    { label: "Runs", n: stats.total },
  ].filter((i) => i.n !== null);
  if (items.length === 0) return null;

  return (
    <dl className="flex flex-wrap gap-x-8 gap-y-3 border-b border-line px-4 py-4 sm:px-5">
      {items.map(({ label, n }) => (
        <div key={label}>
          <dt className={caption}>{label}</dt>
          <dd className={value}>{n}</dd>
        </div>
      ))}
    </dl>
  );
}

function RunRow({ run, now }: { run: SprintHistoryRun; now: number }) {
  const at = runTime(run);
  const ago = timeAgo(at, now);
  const agoLong = timeAgoLong(at, now);
  const scored = run.status === "verified" || run.status === "rejected";

  return (
    <li className="border-t border-line px-4 py-3 first:border-t-0 sm:px-5">
      <div className="flex items-baseline justify-between gap-4">
        <span className={value}>
          <span className="sr-only">{scored ? "Score " : "No score"}</span>
          {scored ? run.score : <span aria-hidden="true">—</span>}
        </span>
        <span className="text-right text-[15px] leading-5">{STATUS_WORD[run.status]}</span>
      </div>
      <div className="flex items-baseline justify-between gap-4 text-[13px] leading-[18px] text-text-muted tabular-nums">
        <span className="min-w-0">
          {run.duration_sec}s, {PRESET_LABEL[run.preset]}
        </span>
        <time dateTime={at} title={agoLong} className="flex-none">
          <span aria-hidden="true">{ago === "now" ? ago : `${ago} ago`}</span>
          <span className="sr-only">{agoLong}</span>
        </time>
      </div>
      {run.status === "rejected" && (
        <p className="mt-1 text-[13px] leading-[18px] text-text-muted">{rejectReason(run.reject_reason ?? undefined)}</p>
      )}
    </li>
  );
}

/** The player's runs, newest first, under their record. Null runs mean the load failed. */
export function SprintHistoryView({
  runs,
  stats,
  now,
}: {
  runs: SprintHistoryRun[] | null;
  stats: SprintHistoryStats | null;
  now: number;
}) {
  return (
    <section
      aria-labelledby="sprint-history"
      className="overflow-hidden rounded-(--radius-lg) border border-line bg-surface"
    >
      {stats && <Stats stats={stats} />}
      <h2 id="sprint-history" className={`${caption} border-b border-line px-4 py-3 sm:px-5`}>
        Latest runs
      </h2>
      {runs === null ? (
        <p role="alert" className="px-4 py-6 text-[15px] leading-5 sm:px-5">
          Couldn&apos;t load your runs.
        </p>
      ) : runs.length === 0 ? (
        <p className="px-4 py-6 text-[15px] leading-5 text-text-muted sm:px-5">No runs yet.</p>
      ) : (
        <ol>
          {newestFirst(runs).map((run) => (
            <RunRow key={run.id} run={run} now={now} />
          ))}
        </ol>
      )}
    </section>
  );
}
