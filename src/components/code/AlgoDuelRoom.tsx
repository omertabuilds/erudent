"use client";

import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import LogoMark from "@/components/Mark";
import { algoDuelApi, algoDuelError, leader, type CodeDuelState } from "@/lib/code/algo-duel";

const POLL_MS = 2000;

// Class strings from the math duel (MatchRoom / Lobby). No new visual style.
const card = "min-w-0 rounded-(--radius-lg) border border-line bg-surface";
const mono = "font-mono text-[12px] tracking-[0.04em] text-text-muted uppercase";
const primary =
  "inline-flex h-11 flex-none cursor-pointer items-center rounded-(--radius-md) bg-text px-[26px] text-[15px] font-semibold text-bg hover:bg-text/90 disabled:cursor-default disabled:opacity-40";

const clock = (ms: number) => {
  const sec = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
};

/** Inline `code` spans; everything else is plain text. Headings are dropped (the title is shown above). */
function Statement({ text }: { text: string }) {
  const paras = text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter((p) => p && !p.startsWith("# "));
  return (
    <div className="flex flex-col gap-3 text-[15px] leading-[23px]">
      {paras.map((p, i) => (
        <p key={i}>
          {p.split("`").map((part, j) =>
            j % 2 ? (
              <code key={j} className="font-mono text-[13px]">
                {part}
              </code>
            ) : (
              <Fragment key={j}>{part.replace(/\*\*/g, "").replace(/\s*\n\s*/g, " ")}</Fragment>
            ),
          )}
        </p>
      ))}
    </div>
  );
}

/**
 * Algo Duel screen (T-68, minimal): problem, editor, Submit, your submissions, the opponent's
 * progress. Not here yet: running the examples in the browser (Pyodide), a real code editor,
 * keystroke log (T-69). Pasting is blocked, per the Modes 1–2 rule.
 */
export default function AlgoDuelRoom({ duelId, header, footer }: { duelId: string; header: ReactNode; footer: ReactNode }) {
  const sb = useRef(createClient()).current;
  const [duel, setDuel] = useState<CodeDuelState | null>(null);
  const [offset, setOffset] = useState(0); // server clock − local clock
  const [now, setNow] = useState(() => Date.now());
  const [source, setSource] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const finishing = useRef(false);

  const refresh = useCallback(async () => {
    try {
      const d = await algoDuelApi.get(sb, duelId);
      setOffset(new Date(d.server_now).getTime() - Date.now());
      setDuel(d);
    } catch (e) {
      setNotice(algoDuelError(e));
    }
  }, [sb, duelId]);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, POLL_MS);
    const c = setInterval(() => setNow(Date.now()), 250);
    return () => {
      clearInterval(t);
      clearInterval(c);
    };
  }, [refresh]);

  const serverNow = now + offset;
  const startsIn = duel ? new Date(duel.started_at).getTime() - serverNow : 0;
  const left = duel ? new Date(duel.ends_at).getTime() - serverNow : 0;
  const active = duel?.status === "active";

  // The clock hit zero: ask the server to close the duel (it waits for judging to finish).
  useEffect(() => {
    if (!active || left > 0 || finishing.current) return;
    finishing.current = true;
    algoDuelApi
      .finish(sb, duelId)
      .then(refresh)
      .finally(() => (finishing.current = false));
  }, [active, left, sb, duelId, refresh]);

  const code = source ?? duel?.problem?.starter_code ?? "";
  const pending = duel?.me.submissions.some((s) => s.status === "queued" || s.status === "running") ?? false;

  async function submit() {
    if (!duel) return;
    setBusy(true);
    setNotice(null);
    try {
      const r = await algoDuelApi.submit(sb, duelId, code);
      const msg: Record<string, string> = {
        busy: "Your last submission is still being judged.",
        too_many: "That's the submission limit for this duel.",
        invalid_source: "Write some code first (20,000 characters at most).",
        time_up: "Time's up.",
        not_started: "The duel hasn't started yet.",
        duel_over: "The duel is over.",
      };
      if (r.status !== "queued") setNotice(msg[r.status] ?? null);
      await refresh();
    } catch (e) {
      setNotice(algoDuelError(e));
    } finally {
      setBusy(false);
    }
  }

  if (!duel) {
    return (
      <div className="flex min-h-screen flex-col bg-bg font-ui text-[17px] leading-[26px] text-text">
        {header}
        <main className="mx-auto flex w-full max-w-[640px] flex-1 items-center justify-center px-4">
          <p className={mono}>{notice ?? "Loading duel"}</p>
        </main>
        {footer}
      </div>
    );
  }

  const total = duel.tests_total;
  const ahead = leader(duel.me, duel.opponent);
  let center: ReactNode;

  if (duel.status !== "active") {
    const word = duel.status === "void" ? "No result" : duel.me.result === "win" ? "You won" : duel.me.result === "loss" ? "You lost" : "Draw";
    const delta = duel.me.elo_after !== null ? duel.me.elo_after - duel.me.elo_before : 0;
    center = (
      <section aria-label="Result" className={`${card} flex w-full max-w-[640px] flex-col items-center gap-4 px-8 py-12 text-center`}>
        <p className={mono}>Algo duel · Code</p>
        <h2 className="text-[40px] leading-none font-semibold tracking-[-0.045em]">{word}</h2>
        <p className="font-mono text-[15px] tabular-nums">
          {duel.me.tests_passed}/{total} vs {duel.opponent.tests_passed}/{total} tests
        </p>
        {duel.status === "finished" && (
          <p className="font-mono text-[13px] text-text-muted tabular-nums">
            Code rating {duel.me.elo_before} → {duel.me.elo_after} ({delta >= 0 ? `+${delta}` : `−${-delta}`})
          </p>
        )}
        <Link href="/code" className={`${primary} mt-2`}>
          Play again
        </Link>
      </section>
    );
  } else if (startsIn > 0 || !duel.problem) {
    center = (
      <section aria-label="Starting" className={`${card} flex w-full max-w-[640px] flex-col items-center px-8 py-12 text-center`}>
        <p className={mono}>Algo duel</p>
        <p aria-live="polite" className="mt-4 font-mono text-[clamp(96px,18vw,160px)] leading-[0.9] font-medium tracking-[-0.04em] tabular-nums">
          {Math.max(1, Math.ceil(startsIn / 1000))}
        </p>
        <p className="mt-6 text-[17px] text-text-muted">One problem. Twenty minutes. Hidden tests decide it.</p>
      </section>
    );
  } else {
    const p = duel.problem;
    center = (
      <div className="flex w-full flex-col gap-6 lg:flex-row lg:items-start">
        <section aria-labelledby="problem-title" className={`${card} flex min-w-0 flex-1 flex-col gap-4 px-5 py-5 md:px-6`}>
          <div>
            <p className={mono}>{p.difficulty} · Python</p>
            <h2 id="problem-title" className="mt-1 text-[24px] leading-tight font-semibold tracking-[-0.035em]">
              {p.title}
            </h2>
          </div>
          <Statement text={p.statement} />
          <div className="border-t border-line pt-4">
            <p className={mono}>Constraints</p>
            <ul className="mt-2 flex flex-col gap-1 font-mono text-[13px]">
              {p.constraints.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
          </div>
          <div className="flex flex-col gap-3 border-t border-line pt-4">
            <p className={mono}>Examples</p>
            {p.examples.map((ex, i) => (
              <div key={i} className="rounded-(--radius-md) border border-line bg-bg px-3.5 py-3 font-mono text-[13px] leading-5">
                <p>
                  {p.entrypoint}({ex.args.map((a) => JSON.stringify(a)).join(", ")}) → {JSON.stringify(ex.expected)}
                </p>
                {ex.explanation && <p className="mt-1 font-ui text-[13px] text-text-muted">{ex.explanation}</p>}
              </div>
            ))}
          </div>
        </section>

        <section aria-label="Your solution" className={`${card} flex min-w-0 flex-1 flex-col gap-4 px-5 py-5 md:px-6`}>
          <textarea
            value={code}
            onChange={(e) => setSource(e.target.value)}
            onPaste={(e) => {
              e.preventDefault();
              setNotice("Pasting is off in Algo Duels.");
            }}
            onDrop={(e) => e.preventDefault()}
            onKeyDown={(e) => {
              if (e.key !== "Tab") return;
              e.preventDefault();
              const t = e.currentTarget;
              const { selectionStart: a, selectionEnd: b } = t;
              setSource(code.slice(0, a) + "    " + code.slice(b));
              requestAnimationFrame(() => t.setSelectionRange(a + 4, a + 4));
            }}
            aria-label="Code editor"
            spellCheck={false}
            autoCapitalize="off"
            autoComplete="off"
            className="min-h-[360px] w-full resize-y rounded-(--radius-md) border border-line bg-bg px-3.5 py-3 font-mono text-[13px] leading-5 text-text"
          />
          <div className="flex flex-wrap items-center gap-4">
            <button type="button" onClick={submit} disabled={busy || pending || left <= 0} className={primary}>
              {pending ? "Judging…" : "Submit"}
            </button>
            <p className="text-[13px] text-text-muted">Runs on the hidden tests. Your best result counts.</p>
          </div>
          {notice && (
            <p role="alert" className="text-[14px] font-medium text-accent-text">
              {notice}
            </p>
          )}
          {duel.me.submissions.length > 0 && (
            <ol className="flex flex-col gap-1 border-t border-line pt-4 font-mono text-[13px] tabular-nums">
              {duel.me.submissions.map((s, i) => (
                <li key={s.id} className="flex justify-between gap-4">
                  <span>
                    #{i + 1} · {clock(s.ms_from_start)}
                  </span>
                  <span className="text-text-muted">
                    {s.status === "judged" ? `${s.tests_passed}/${s.tests_total}` : s.status === "error" ? "not judged" : "judging"}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </section>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-bg font-ui text-[17px] leading-[26px] text-text">
      <header className="flex items-center justify-between gap-4 border-b border-line px-4 py-[18px] md:px-10">
        <div className={`flex min-w-0 items-center gap-4 ${mono} text-[#6e6a62]`}>
          <Link href="/code" aria-label="Erudent code lobby" className="flex min-h-11 items-center text-text">
            <LogoMark size={20} />
          </Link>
          <span className="truncate">Algo duel · Code</span>
        </div>
        {active && startsIn <= 0 && (
          <p aria-label="Time left" className="font-mono text-[15px] tabular-nums">
            {clock(left)}
          </p>
        )}
      </header>

      <main className="mx-auto w-full max-w-[1320px] flex-1 px-4 py-6 md:px-10 md:py-8">
        <h1 className="sr-only">
          Algo duel: @{duel.me.username} against @{duel.opponent.username}
        </h1>
        <div className="mb-6 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 border-b border-line pb-4">
          <p className="truncate font-mono text-[13px] tabular-nums">
            @{duel.me.username} · {duel.me.tests_passed}/{total}
            {ahead === "a" && active && <span className="text-text-muted"> · ahead</span>}
          </p>
          <span className={mono}>vs</span>
          <p className="truncate text-right font-mono text-[13px] tabular-nums">
            {ahead === "b" && active && <span className="text-text-muted">ahead · </span>}
            {duel.opponent.tests_passed}/{total} · @{duel.opponent.username}
          </p>
        </div>
        <div className="flex flex-col items-center">{center}</div>
      </main>
    </div>
  );
}
