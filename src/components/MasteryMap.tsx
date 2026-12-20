"use client";

import { useMemo, useState } from "react";
import { authNote } from "@/components/ui";
import { CLEAR_AT, TIER_ABBR, clearsLabel, defaultTopic, overallScore, topicStats, type MasteryRow } from "@/lib/mastery";

const num = (n: number) => n.toLocaleString("en-US");

/** The mastery list: one row per topic (name, score, thin bar). Tier details show for the selected row, and on hover/focus. */
export default function MasteryMap({ rows }: { rows: MasteryRow[] }) {
  const stats = useMemo(() => topicStats(rows), [rows]);
  const [selected, setSelected] = useState(() => defaultTopic(stats));

  const total = stats.reduce((s, t) => s + t.answers, 0);
  const empty = total === 0;

  return (
    <section aria-labelledby="mastery-title" className="mt-(--space-6)">
      <h2
        id="mastery-title"
        className="text-[11px] leading-4 font-normal tracking-[0.14em] text-text-muted uppercase"
      >
        Mastery {overallScore(stats)} · {num(total)} answers
      </h2>

      <ul className="mt-(--space-4) grid grid-cols-1 gap-x-(--space-8) gap-y-(--space-4) md:grid-cols-2">
        {stats.map((t, i) => (
          <li key={t.name} className="group min-w-0">
            <button
              type="button"
              aria-expanded={i === selected}
              onClick={() => setSelected(i)}
              className="min-h-11 w-full cursor-pointer py-(--space-2) text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text"
            >
              <span className="flex items-baseline justify-between gap-(--space-4)">
                <span className="text-text">{t.name}</span>
                <span className="text-text-muted tabular-nums">{t.score}</span>
              </span>
              <span className="mt-(--space-2) block h-0.5 w-full bg-line">
                <span className="block h-full bg-text" style={{ width: `${t.score}%` }} />
              </span>
            </button>
            <div
              className={`pt-(--space-2) text-[13px] leading-[18px] text-text-muted ${
                i === selected ? "block" : "hidden md:group-hover:block group-focus-within:block"
              }`}
            >
              <p className="flex flex-wrap gap-x-(--space-3)">
                {t.tiers.map((r, k) => (
                  <span key={TIER_ABBR[k]} className={r.attempted && r.correct / r.attempted >= CLEAR_AT ? "text-text" : ""}>
                    {`${TIER_ABBR[k]} ${r.attempted ? `${r.correct}/${r.attempted}` : "—"}`}
                  </span>
                ))}
              </p>
              <p>Clears {clearsLabel(t.clears)}</p>
            </div>
          </li>
        ))}
      </ul>

      {empty && <p className={`mt-(--space-4) ${authNote}`}>Answer questions to light this up.</p>}
    </section>
  );
}
