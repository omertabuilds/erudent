"use client";

import { useEffect, useRef } from "react";
import type { SprintOp } from "@/lib/sprint";
import type { SprintResult, SprintStats } from "@/lib/sprint-client";
import {
  RUN_AGAIN_DELAY_MS,
  acceptsRunAgain,
  formatSeconds,
  opSpeeds,
  rejectReason,
  scoreDeltas,
  slowestSolves,
  type Solve,
} from "@/lib/sprint-results";
import { formatDelta, spokenProblem, statusLine } from "@/lib/sprint-run";
import { caption } from "@/components/ui";

const OP_LABEL: Record<SprintOp, string> = { add: "Add", sub: "Subtract", mul: "Multiply", div: "Divide" };

/** A finished run. The score is the server's; the speeds come from the keys this browser sent. */
export default function SprintResults({
  result,
  solves,
  stats,
  onRunAgain,
}: {
  result: SprintResult;
  solves: Solve[];
  stats: SprintStats | null;
  onRunAgain: () => void;
}) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const shownAt = useRef(Infinity); // until mounted, nothing runs again

  // Focus goes to the heading, not the button, so a key still held from the run can't press it.
  useEffect(() => {
    shownAt.current = performance.now();
    headingRef.current?.focus();
  }, []);

  // Enter anywhere runs again. Buttons and links keep their own Enter.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!acceptsRunAgain(e, performance.now() - shownAt.current)) return;
      if ((e.target as HTMLElement | null)?.closest?.("button, a, input, textarea, select")) return;
      e.preventDefault();
      onRunAgain();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onRunAgain]);

  /** A tap meant for the phone keyboard can land here as the keyboard closes. */
  function onClick() {
    if (performance.now() - shownAt.current >= RUN_AGAIN_DELAY_MS) onRunAgain();
  }

  const rejected = result.status === "rejected";
  const counts = !rejected && result.status !== "expired";
  const { pb, last10Avg } = scoreDeltas(result.score, counts ? stats : null);
  const deltas = [
    { label: "vs PB", delta: pb },
    { label: "vs last 10 avg", delta: last10Avg },
  ].filter((d): d is { label: string; delta: number } => d.delta !== null);

  return (
    <section aria-labelledby="sprint-results" className="rounded-(--radius-lg) border border-line bg-surface p-5 md:p-8">
      <div className="flex flex-col items-center gap-3 text-center text-[15px] leading-5">
        <h2 id="sprint-results" ref={headingRef} tabIndex={-1} className={`${caption} outline-none!`}>
          Results
        </h2>
        <p className={bigNumber}>
          <span className="sr-only">Final score: </span>
          {result.score}
        </p>
        {result.isPB && counts && <p className="border-b-2 border-pencil font-semibold">New PB</p>}
        <p role="status" className="text-text-muted">
          {rejected ? `Unverified. ${rejectReason(result.reason)}` : statusLine(result.status, false)}
        </p>
      </div>

      {deltas.length > 0 && (
        <dl className="mt-6 flex flex-wrap justify-center gap-x-8 gap-y-3 text-center">
          {deltas.map(({ label, delta }) => (
            <div key={label}>
              <dt className={caption}>{label}</dt>
              <dd className={`${value} ${delta < 0 ? "text-pencil" : ""}`}>{formatDelta(delta)}</dd>
            </div>
          ))}
        </dl>
      )}

      {solves.length > 0 && (
        <>
          <div className="mt-6 border-t border-line pt-4">
            <h3 className={caption}>Average time</h3>
            <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
              {opSpeeds(solves).map(({ op, avgMs }) => (
                <div key={op} className="min-w-0">
                  <dt className={caption}>{OP_LABEL[op]}</dt>
                  <dd className={value}>{formatSeconds(avgMs)}</dd>
                </div>
              ))}
            </dl>
          </div>

          <div className="mt-6 border-t border-line pt-4">
            <h3 className={caption}>Slowest problems</h3>
            <ol className="mt-3 flex flex-col gap-2 text-[15px] leading-5 tabular-nums">
              {slowestSolves(solves).map(({ problem, ms }) => (
                <li key={problem.index} className="flex items-baseline justify-between gap-4">
                  <span className="min-w-0 font-semibold wrap-anywhere">
                    <span aria-hidden="true">{problem.display}</span>
                    <span className="sr-only">{spokenProblem(problem)}</span>
                  </span>
                  <span className="flex-none text-text-muted">{formatSeconds(ms)}</span>
                </li>
              ))}
            </ol>
          </div>
        </>
      )}

      <div className="mt-6 flex flex-col items-center gap-3">
        <button
          type="button"
          onClick={onClick}
          onKeyDown={(e) => e.repeat && e.preventDefault()}
          className="inline-flex h-11 flex-none cursor-pointer items-center justify-center rounded-(--radius-md) bg-text px-4 text-[14px] font-semibold text-bg hover:bg-text/90 sm:px-[22px]"
        >
          Run again
        </button>
        <p className={`${caption} hidden md:block`}>Enter to run again</p>
      </div>
    </section>
  );
}

const bigNumber = "text-[72px] leading-none font-extrabold tracking-[-0.03em] tabular-nums";
const value = "text-[19px] leading-[29px] font-semibold tabular-nums";
