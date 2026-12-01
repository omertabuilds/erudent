"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { createClient } from "@/lib/supabase/client";
import { friendlyError, type SprintPaceAgainst, type SprintPreset } from "@/lib/erudent";
import { DEFAULT_SPRINT_SETTINGS, SPRINT_LABEL, generateSprintProblems, type SprintProblem } from "@/lib/sprint";
import {
  sprintPace,
  sprintStats,
  startSprint,
  submitSprint,
  type SprintPayload,
  type SprintResult,
  type SprintStats,
} from "@/lib/sprint-client";
import { readCustomSettings, readPaceChoice, resolveSprintRun, useCustomSettings } from "@/lib/sprint-prefs";
import { solveTimes, type Solve } from "@/lib/sprint-results";
import {
  applyInput,
  cleanKeylog,
  clockLabel,
  countdownAt,
  formatDelta,
  newRun,
  paceDelta,
  spokenProblem,
  MAX_KEYLOG,
  type RunState,
} from "@/lib/sprint-run";
import { check } from "@/lib/warmup";
import SprintResults from "@/components/SprintResults";
import { caption } from "@/components/ui";

type Phase = "idle" | "starting" | "startError" | "countdown" | "live" | "submitting" | "submitError" | "done";
type Session = { runId: string; problems: SprintProblem[]; durationMs: number; against: SprintPaceAgainst | null };
type Results = { result: SprintResult; solves: Solve[]; stats: SprintStats | null };

/**
 * A timed arithmetic run. The server picks the seed and scores the keylog; this screen only plays it.
 * Every phase draws the same fixed-height slots, so nothing moves while you type.
 * `autoStart`: opened from the play card, so the run starts without pressing Start.
 */
export default function SprintRoom({ preset, autoStart }: { preset: SprintPreset; autoStart: boolean }) {
  const sb = useRef(createClient()).current;
  const [phase, setPhase] = useState<Phase>("idle");
  const [session, setSession] = useState<Session | null>(null);
  const [run, setRun] = useState<RunState>(newRun);
  const [count, setCount] = useState(3);
  const [elapsed, setElapsed] = useState(0);
  const [pace, setPace] = useState<number[] | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [results, setResults] = useState<Results | null>(null);
  const [error, setError] = useState("");
  const custom = useCustomSettings(); // for the idle clock; start() reads its own

  const inputRef = useRef<HTMLInputElement>(null);
  const actionRef = useRef<HTMLButtonElement>(null); // the main button on screen, if any
  const token = useRef(0); // bumped on start, abandon and unmount; a response with an old one is ignored
  const busy = useRef(false); // a run is starting or under way
  const sending = useRef(false);
  const runRef = useRef(run); // ahead of the React state, for fast typing
  const t0 = useRef<number | null>(null); // when the first problem rendered
  const meta = useRef({ tabSwitches: 0, pasteAttempts: 0 });
  const payload = useRef<SprintPayload | null>(null); // set once, when time is up
  const stats = useRef<SprintStats | null>(null); // the record before this run; fixed once payload is set

  useEffect(
    () => () => {
      token.current += 1;
      busy.current = false;
      sending.current = false;
    },
    [],
  );

  // Start, Try again and Keep going take Enter as soon as they appear.
  useEffect(() => {
    actionRef.current?.focus();
  }, [phase, confirming]);

  const reset = useCallback(() => {
    token.current += 1;
    runRef.current = newRun();
    t0.current = null;
    meta.current = { tabSwitches: 0, pasteAttempts: 0 };
    payload.current = null;
    stats.current = null;
    setRun(runRef.current);
    setSession(null);
    setCount(3);
    setElapsed(0);
    setPace(null);
    setConfirming(false);
    setResults(null);
    setError("");
  }, []);

  async function start() {
    if (busy.current) return;
    busy.current = true;
    // The results screen has no input: draw it now, so it can take focus inside the click, or phones
    // won't open their keyboard.
    flushSync(() => {
      reset();
      setPhase("starting");
    });
    inputRef.current?.focus();
    const mine = token.current;
    const chosen = resolveSprintRun(preset, readCustomSettings(), readPaceChoice());
    const { against } = chosen;
    try {
      const { runId, seed, settings } = await startSprint(sb, { preset: chosen.preset, settings: chosen.settings });
      if (token.current !== mine) return;
      // Each solve takes at least one key, so this many problems can't run out.
      const problems = generateSprintProblems(seed, MAX_KEYLOG, settings);
      setSession({ runId, problems, durationMs: settings.durationSec * 1000, against });
      setPhase("countdown");
      if (against) {
        sprintPace(sb, { preset: chosen.preset, settings, against }).then((p) => {
          if (token.current === mine) setPace(p);
        });
      }
      sprintStats(sb, chosen.preset).then((s) => {
        if (token.current === mine && !payload.current) stats.current = s;
      });
    } catch (e) {
      if (token.current !== mine) return;
      busy.current = false;
      setError(friendlyError(e));
      setPhase("startError");
    }
  }

  // Auto start, once. A timeout, because start() uses flushSync; StrictMode's first mount clears its own.
  // Dropping start=1 stops a reload from starting another run. Going Back can restore this page with
  // its old props, so the URL has the last word.
  const pendingAutoStart = useRef(autoStart);
  useEffect(() => {
    if (!pendingAutoStart.current) return;
    const timer = setTimeout(() => {
      pendingAutoStart.current = false;
      if (new URLSearchParams(window.location.search).get("start") !== "1") return;
      window.history.replaceState(null, "", `/sprint?preset=${preset}`);
      start();
    }, 0);
    return () => clearTimeout(timer);
  });

  function abandon() {
    busy.current = false;
    reset();
    setPhase("idle");
  }

  const send = useCallback(async () => {
    const sent = payload.current;
    if (sending.current || !sent || !session) return;
    sending.current = true;
    const mine = token.current;
    setError("");
    setPhase("submitting");
    try {
      const r = await submitSprint(sb, sent);
      if (token.current !== mine) return;
      busy.current = false;
      setResults({
        result: r,
        solves: solveTimes(session.problems, sent.keylog, session.durationMs),
        stats: stats.current,
      });
      setPhase("done");
    } catch (e) {
      if (token.current !== mine) return;
      setError(friendlyError(e));
      setPhase("submitError");
    } finally {
      if (token.current === mine) sending.current = false;
    }
  }, [sb, session]);

  const finish = useCallback(() => {
    if (!session || payload.current) return;
    payload.current = {
      runId: session.runId,
      keylog: cleanKeylog(runRef.current.keylog, session.durationMs),
      clientMeta: { ...meta.current, userAgent: navigator.userAgent },
    };
    setElapsed(session.durationMs);
    setConfirming(false);
    send();
  }, [session, send]);

  // 3-2-1.
  useEffect(() => {
    if (phase !== "countdown") return;
    const from = performance.now();
    const timer = setInterval(() => {
      const n = countdownAt(performance.now() - from);
      if (n === 0) setPhase("live");
      else setCount(n);
    }, 50);
    return () => clearInterval(timer);
  }, [phase]);

  // The run's clock starts when the first problem is on screen.
  useLayoutEffect(() => {
    if (phase === "live" && t0.current === null) t0.current = performance.now();
  }, [phase]);

  useEffect(() => {
    if (phase !== "live" || !session) return;
    const timer = setInterval(() => {
      if (t0.current === null) return;
      const ms = performance.now() - t0.current;
      if (ms >= session.durationMs) finish();
      else setElapsed(ms);
    }, 100);
    const onVisibility = () => {
      if (document.visibilityState === "hidden") meta.current.tabSwitches += 1;
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [phase, session, finish]);

  const keepGoing = useCallback(() => {
    setConfirming(false);
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    if (phase !== "countdown" && phase !== "live") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.repeat) return;
      e.preventDefault();
      if (confirming) keepGoing();
      else setConfirming(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [phase, confirming, keepGoing]);

  function onChange(raw: string) {
    if (phase !== "live" || !session || t0.current === null || payload.current) return;
    const ms = performance.now() - t0.current;
    if (ms >= session.durationMs) return finish();
    runRef.current = applyInput(runRef.current, raw, ms, session.problems, session.durationMs);
    setRun(runRef.current);
  }

  /** Pasting and dropping text are both blocked, and counted while live. */
  function blockPaste(e: React.SyntheticEvent) {
    e.preventDefault();
    if (phase === "live" && !payload.current) meta.current.pasteAttempts += 1;
  }

  const idleSettings = resolveSprintRun(preset, custom, "off").settings ?? DEFAULT_SPRINT_SETTINGS;
  const durationMs = session?.durationMs ?? idleSettings.durationSec * 1000;
  const problem = phase === "live" ? (session?.problems[run.index] ?? null) : null;
  const inRun = phase === "countdown" || phase === "live";
  const ended = phase === "submitting" || phase === "submitError";
  const delta = phase === "live" || ended ? paceDelta(run.score, pace, elapsed) : null;
  const behind = delta !== null && delta < 0;
  const problemText = problem ? `${problem.display} =` : "";

  const header = (
    <header>
      <p className="font-mono text-[11px] tracking-[0.12em] text-text-muted uppercase">Mathematics · Arithmetic</p>
      <h1 className="mt-1.5 text-[32px] leading-none font-semibold tracking-[-0.045em]">{SPRINT_LABEL}</h1>
    </header>
  );

  if (phase === "done" && results) {
    return (
      <div className={shell}>
        {header}
        <SprintResults {...results} onRunAgain={start} />
      </div>
    );
  }

  return (
    <div className={shell}>
      {header}

      <section aria-label="Run" className="rounded-(--radius-lg) border border-line bg-surface p-5 md:p-8">
        {/* HUD */}
        <div className="flex h-14 items-start justify-between gap-4">
          <div>
            <p className={caption}>Time</p>
            <p role="timer" aria-live="off" aria-label="Time left" className={hudValue}>
              {clockLabel(elapsed, durationMs)}
            </p>
          </div>
          <div className="text-right">
            <p className={caption}>Score</p>
            <p className={hudValue}>{run.score}</p>
          </div>
        </div>

        {/* Pacing. Keeps its height with no pace. */}
        <div className={`mt-4 flex h-6 items-center gap-3 ${delta === null ? "invisible" : ""}`}>
          <span className={`${caption} flex-none`}>{session?.against === "avg10" ? "vs last 10" : "vs best"}</span>
          <span aria-hidden="true" className="relative h-1 flex-1 rounded-full bg-surface-raised">
            <span
              className={`absolute inset-y-0 ${behind ? "right-1/2 rounded-l-full bg-pencil" : "left-1/2 rounded-r-full bg-text"}`}
              style={{ width: `${Math.min(10, Math.abs(delta ?? 0)) * 5}%` }}
            />
            <span className="absolute -top-1 left-1/2 h-3 w-0.5 -translate-x-1/2 bg-rule" />
          </span>
          <span
            className={`w-10 flex-none text-right text-[15px] font-semibold tabular-nums ${behind ? "text-pencil" : "text-text-muted"}`}
          >
            {formatDelta(delta ?? 0)}
          </span>
        </div>

        {/* Problem or 3-2-1 */}
        <div className="mt-6 flex h-24 items-center justify-center text-center">
          {problem ? (
            <p
              aria-hidden="true"
              className={`${problemSize(problemText)} leading-none font-extrabold tracking-[-0.03em] whitespace-nowrap tabular-nums`}
            >
              {problemText}
            </p>
          ) : phase === "countdown" ? (
            <p aria-hidden="true" className={bigNumber}>
              {count}
            </p>
          ) : phase === "submitting" || phase === "submitError" ? (
            <p className="text-text-muted">Time.</p>
          ) : (
            <p className="text-text-muted">Type the answer. It moves on by itself.</p>
          )}
        </div>

        {/* Never disabled: Start has to be able to focus it. Keys only count while live. */}
        <input
          ref={inputRef}
          value={run.value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
          onPaste={blockPaste}
          onDrop={blockPaste}
          type="text"
          inputMode="numeric"
          pattern="[0-9]*"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          tabIndex={inRun ? 0 : -1}
          aria-disabled={phase !== "live"}
          aria-label={problem ? `${spokenProblem(problem)} equals` : "Answer"}
          aria-invalid={!!problem && check(run.value, problem.answer) === "wrong"}
          className={`mx-auto mt-4 block h-16 w-full max-w-[18rem] rounded-(--radius-md) border border-rule bg-bg px-4 text-center text-[28px] font-extrabold text-text tabular-nums aria-invalid:border-text ${
            inRun || phase === "starting" ? "" : "opacity-40"
          }`}
        />

        {/* Message, confirm or main button */}
        <div className="mt-6 flex h-[116px] flex-col items-center justify-start gap-3 text-center text-[15px] leading-5">
          {phase === "idle" && (
            <button ref={actionRef} type="button" onClick={start} className={primary}>
              Start
            </button>
          )}

          {phase === "starting" && (
            <p role="status" className="text-text-muted">
              Starting…
            </p>
          )}

          {inRun &&
            (confirming ? (
              <div role="group" aria-labelledby="abandon-run" className="flex flex-col items-center gap-3">
                <p id="abandon-run">Abandon this run?</p>
                <div className="flex gap-2">
                  <button ref={actionRef} type="button" onClick={keepGoing} className={primary}>
                    Keep going
                  </button>
                  <button type="button" onClick={abandon} className={secondary}>
                    Abandon run
                  </button>
                </div>
              </div>
            ) : (
              <p className={`${caption} hidden md:block`}>Esc to abandon</p>
            ))}

          {phase === "submitting" && (
            <p role="status" className="text-text-muted">
              Sending your run…
            </p>
          )}

          {(phase === "startError" || phase === "submitError") && (
            <>
              <p role="alert">{error}</p>
              <button
                ref={actionRef}
                type="button"
                onClick={phase === "startError" ? start : send}
                onKeyDown={(e) => phase === "submitError" && e.repeat && e.preventDefault()} // a held Enter doesn't resend
                className={primary}
              >
                Try again
              </button>
            </>
          )}
        </div>
      </section>
    </div>
  );
}

/** Custom ranges can make long problems. Each size fits a 320px phone. */
const problemSize = (text: string) =>
  text.length <= 12
    ? "text-[clamp(36px,11vw,72px)]"
    : text.length <= 18
      ? "text-[clamp(22px,6.5vw,48px)]"
      : "text-[clamp(16px,4.6vw,32px)]";

const shell = "mx-auto flex w-full max-w-[720px] flex-col gap-4";
const hudValue = "text-[28px] leading-8 font-semibold tracking-[-0.03em] tabular-nums";
const bigNumber = "text-[72px] leading-none font-extrabold tracking-[-0.03em] tabular-nums";
const button =
  "inline-flex h-11 flex-none cursor-pointer items-center justify-center rounded-(--radius-md) px-4 text-[14px] sm:px-[22px]";
const primary = `${button} bg-text font-semibold text-bg hover:bg-text/90`;
const secondary = `${button} border border-rule text-text hover:border-text-muted`;
