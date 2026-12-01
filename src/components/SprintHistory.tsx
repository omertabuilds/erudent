"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { friendlyError } from "@/lib/erudent";
import { SPRINT_LABEL } from "@/lib/sprint";
import {
  sprintHistory,
  sprintStats,
  sprintTrend,
  type SprintHistoryPage,
  type SprintHistoryRun,
  type SprintStats,
} from "@/lib/sprint-client";
import { presetLabel, runDate, scoreLabel, scoreSeries, statTiles, statusLabel } from "@/lib/sprint-history";
import EloChart from "@/components/EloChart";
import { caption } from "@/components/ui";

type Summary = { stats: SprintStats; trend: SprintHistoryRun[] };
type List = SprintHistoryPage & { page: number };

/** The player's Sprint runs: totals, score trend and every run, 20 to a page. */
export default function SprintHistory() {
  const sb = useRef(createClient()).current;
  const [summary, setSummary] = useState<Summary | null>(null);
  const [list, setList] = useState<List | null>(null);
  const [error, setError] = useState(""); // the first load failed
  const [turning, setTurning] = useState(false); // a page change is under way
  const [failed, setFailed] = useState<{ page: number; message: string } | null>(null); // a page change failed

  const token = useRef(0); // bumped on every load and on unmount; a response with an old one is ignored
  const titleRef = useRef<HTMLHeadingElement>(null);
  const listTitleRef = useRef<HTMLHeadingElement>(null);

  const load = useCallback(async () => {
    const mine = ++token.current;
    try {
      const [stats, trend, first] = await Promise.all([
        sprintStats(sb),
        sprintTrend(sb),
        sprintHistory(sb, { page: 0 }),
      ]);
      if (token.current !== mine) return;
      setSummary({ stats, trend });
      setList({ ...first, page: 0 });
    } catch (e) {
      if (token.current === mine) setError(friendlyError(e));
    }
  }, [sb]);

  useEffect(() => {
    load();
    return () => {
      token.current += 1;
    };
  }, [load]);

  // Both "Try again" buttons go away when pressed, so focus moves to the heading above them.
  function retryLoad() {
    titleRef.current?.focus();
    setError("");
    load();
  }

  function retryPage(page: number) {
    listTitleRef.current?.focus();
    turnTo(page);
  }

  async function turnTo(page: number) {
    if (turning) return;
    const mine = ++token.current;
    setFailed(null);
    setTurning(true);
    try {
      const next = await sprintHistory(sb, { page });
      if (token.current !== mine) return;
      setList({ ...next, page });
    } catch (e) {
      if (token.current === mine) setFailed({ page, message: friendlyError(e) });
    } finally {
      if (token.current === mine) setTurning(false);
    }
  }

  const ready = summary && list;
  const noRuns = list !== null && list.page === 0 && list.runs.length === 0;

  return (
    <div className="mx-auto flex w-full max-w-[720px] flex-col gap-4">
      <header>
        <p className="font-mono text-[11px] tracking-[0.12em] text-text-muted uppercase">Mathematics · Arithmetic</p>
        <h1 ref={titleRef} tabIndex={-1} className="mt-1.5 text-[32px] leading-none font-semibold tracking-[-0.045em]">
          {SPRINT_LABEL} history
        </h1>
      </header>

      {error ? (
        <div className={`${card} flex flex-col items-start gap-4 p-5 text-[15px] leading-5 md:p-8`}>
          <p role="alert">{error}</p>
          <button type="button" onClick={retryLoad} className={primary}>
            Try again
          </button>
        </div>
      ) : !ready ? (
        <p role="status" className={`${card} p-5 text-[15px] leading-5 text-text-muted md:p-8`}>
          Loading your runs…
        </p>
      ) : noRuns ? (
        <div className={`${card} flex flex-col items-start gap-4 p-5 text-[15px] leading-5 md:p-8`}>
          <p className="text-text-muted">You have no runs yet.</p>
          <Link href="/sprint" className={primary}>
            Start a run
          </Link>
        </div>
      ) : (
        <>
          <dl className="flex flex-wrap overflow-hidden rounded-(--radius-lg) border border-line">
            {statTiles(summary.stats).map((s) => (
              <div
                key={s.k}
                className="-mt-px -ml-px flex min-w-[140px] flex-1 flex-col-reverse justify-end border-t border-l border-line px-5 py-[18px]"
              >
                <dt className={`mt-1 leading-4 ${mono}`}>{s.k}</dt>
                <dd className="font-mono text-[22px] leading-7 font-semibold tracking-[-0.03em] tabular-nums">{s.v}</dd>
              </div>
            ))}
          </dl>

          <Trend runs={summary.trend} />

          <section aria-labelledby="runs-title" className="overflow-hidden rounded-(--radius-lg) border border-line">
            <h2 ref={listTitleRef} id="runs-title" tabIndex={-1} className={`px-5 py-3.5 font-normal -outline-offset-2 ${mono}`}>
              Runs
            </h2>

            <ol aria-busy={turning}>
              {list.runs.map((r) => (
                <li
                  key={r.id}
                  className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 border-t border-line px-4 py-[11px] sm:grid-cols-[minmax(0,1fr)_72px_96px_96px] sm:px-5"
                >
                  <time dateTime={r.date} className="font-mono text-[13px] tabular-nums">
                    {runDate(r.date)}
                  </time>
                  <span className="text-right font-mono text-[15px] font-semibold tabular-nums">
                    <span className="sr-only">Score </span>
                    {scoreLabel(r)}
                  </span>
                  <span className={`${caption} sm:text-right`}>{presetLabel(r.preset)}</span>
                  <span className={`${caption} text-right`}>{statusLabel(r.status)}</span>
                </li>
              ))}
            </ol>

            {failed && (
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-3 text-[15px] leading-5 sm:px-5">
                <p role="alert">{failed.message}</p>
                <button type="button" onClick={() => retryPage(failed.page)} className={primary}>
                  Try again
                </button>
              </div>
            )}

            {(list.page > 0 || list.hasMore) && (
              <nav
                aria-label="Pages of runs"
                className="flex items-center justify-between gap-2 border-t border-line px-4 py-3 sm:px-5"
              >
                <PageButton off={turning || list.page === 0} onClick={() => turnTo(list.page - 1)}>
                  Previous
                </PageButton>
                <p role="status" className={`${caption} min-w-0 text-center tabular-nums`}>
                  {turning ? "Loading…" : `Page ${list.page + 1}`}
                </p>
                <PageButton off={turning || !list.hasMore} onClick={() => turnTo(list.page + 1)}>
                  Next
                </PageButton>
              </nav>
            )}
          </section>
        </>
      )}
    </div>
  );
}

function Trend({ runs }: { runs: SprintHistoryRun[] }) {
  const series = scoreSeries(runs);
  const scores = series.map((p) => p.elo);
  const num = (n: number) => n.toLocaleString("en-US");
  return (
    <EloChart
      points={series}
      next={null}
      title="Score"
      unit={["verified run", "verified runs"]}
      count={series.length}
      aria={
        series.length > 0
          ? `Score over your last ${series.length} verified runs. First ${num(scores[0])}, last ${num(scores[scores.length - 1])}, high ${num(Math.max(...scores))}.`
          : undefined
      }
      empty="The score line starts after two verified runs."
    />
  );
}

/** aria-disabled, not disabled: the button keeps focus on the first and last page and while loading. */
function PageButton({ off, onClick, children }: { off: boolean; onClick: () => void; children: string }) {
  return (
    <button
      type="button"
      aria-disabled={off}
      onClick={() => {
        if (!off) onClick();
      }}
      className={`${secondary} aria-disabled:cursor-default aria-disabled:opacity-50 aria-disabled:hover:border-rule`}
    >
      {children}
    </button>
  );
}

const card = "rounded-(--radius-lg) border border-line bg-surface";
const mono = "font-mono text-[10px] tracking-[0.14em] text-text-muted uppercase";
const button =
  "inline-flex h-11 flex-none cursor-pointer items-center justify-center rounded-(--radius-md) px-4 text-[14px] sm:px-[22px]";
const primary = `${button} bg-text font-semibold text-bg hover:bg-text/90`;
const secondary = `${button} border border-rule text-text hover:border-text-muted`;
