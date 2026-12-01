"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { DEFAULT_SPRINT_SETTINGS, SPRINT_LABEL, type SprintOp } from "@/lib/sprint";
import {
  paceAgainst,
  parseDraft,
  saveCustomSettings,
  savePaceChoice,
  toDraft,
  useCustomSettings,
  usePaceChoice,
  SPRINT_OP_LABEL,
  type PaceChoice,
  type SprintDraft,
  type SprintOpDraft,
} from "@/lib/sprint-prefs";

const OPS: { op: SprintOp; hint?: string }[] = [
  { op: "add" },
  { op: "sub", hint: "Addition with these ranges, in reverse: 5 + 7 becomes 12 − 5." },
  { op: "mul" },
  { op: "div", hint: "Multiplication with these ranges, in reverse: 5 × 7 becomes 35 ÷ 5." },
];
const FIELDS = [
  { key: "aMin", label: "First min" },
  { key: "aMax", label: "First max" },
  { key: "bMin", label: "Second min" },
  { key: "bMax", label: "Second max" },
] as const;
const PACES: { value: PaceChoice; label: string }[] = [
  { value: "pb", label: "PB" },
  { value: "avg10", label: "Last 10" },
  { value: "off", label: "Off" },
];

/**
 * The Sprint card. Standard: the fixed 120 s run. Custom: your own duration, operations and ranges.
 * Choices are kept on this device; /sprint reads them when the run starts.
 */
export default function SprintLobby() {
  const router = useRouter();
  const saved = useCustomSettings();
  const choice = usePaceChoice();
  const [mode, setMode] = useState<"standard" | "custom">("standard");
  /** Null until the first edit: the form shows what's saved, and nothing saved later overwrites typing. */
  const [edited, setEdited] = useState<SprintDraft | null>(null);
  const [error, setError] = useState<string | null>(null);

  const custom = mode === "custom";
  const draft = edited ?? toDraft(saved ?? DEFAULT_SPRINT_SETTINGS);
  // A saved PB pace can't apply to custom runs, so it shows as Off there.
  const pace = custom ? (paceAgainst("custom", choice) ?? "off") : choice;

  function edit(next: SprintDraft) {
    setEdited(next);
    setError(null);
  }

  function editOp(op: SprintOp, change: Partial<SprintOpDraft>) {
    edit({ ...draft, ops: { ...draft.ops, [op]: { ...draft.ops[op], ...change } } });
  }

  function startCustom(e: React.FormEvent) {
    e.preventDefault();
    const parsed = parseDraft(draft);
    if ("error" in parsed) return setError(parsed.error);
    setError(null);
    saveCustomSettings(parsed.settings);
    router.push("/sprint?preset=custom&start=1");
  }

  return (
    <section aria-labelledby="sprint-title" className={`${card} flex flex-col gap-[18px] px-5 py-5 md:px-6 md:py-[22px]`}>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 id="sprint-title" className="text-[24px] leading-tight font-semibold tracking-[-0.035em]">
            {SPRINT_LABEL}
          </h2>
          <p className={`${mono} mt-1`}>Timed arithmetic · No rating change</p>
        </div>
        <div className="flex gap-1 rounded-(--radius-md) border border-line bg-bg p-[3px]" role="group" aria-label="Sprint type">
          <button type="button" className={segment} aria-pressed={!custom} onClick={() => setMode("standard")}>
            Standard
          </button>
          <button type="button" className={segment} aria-pressed={custom} onClick={() => setMode("custom")}>
            Custom
          </button>
        </div>
      </div>

      <fieldset className="min-w-0">
        <legend className={`${mono} mb-2`}>Pace against</legend>
        <div className="flex flex-wrap gap-2">
          {PACES.map(({ value, label }) => (
            <label key={value} className="relative cursor-pointer has-[:disabled]:cursor-default">
              <input
                type="radio"
                name="sprint-pace"
                value={value}
                checked={pace === value}
                disabled={custom && value === "pb"}
                onChange={() => savePaceChoice(value)}
                className="peer sr-only"
              />
              <span className="inline-flex h-11 items-center rounded-(--radius-md) border border-line px-4 text-[14px] text-text-muted peer-checked:border-text peer-checked:font-semibold peer-checked:text-text peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-focus peer-disabled:opacity-40">
                {label}
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      {!custom && (
        <div className="flex">
          <Link href="/sprint?preset=zetamac&start=1" className={primary}>
            Standard 120s
          </Link>
        </div>
      )}

      <form noValidate hidden={!custom} onSubmit={startCustom} className="flex flex-col gap-[18px]">
        <label className="flex w-[8.5rem] flex-col gap-1.5">
          <span className={note}>Duration (seconds)</span>
          <input
            value={draft.durationSec}
            onChange={(e) => edit({ ...draft, durationSec: e.target.value })}
            inputMode="numeric"
            autoComplete="off"
            className={field}
          />
        </label>

        <div className="grid gap-x-8 gap-y-4 lg:grid-cols-2">
          {OPS.map(({ op, hint }) => (
            <fieldset key={op} className="min-w-0 border-t border-line pt-2">
              <legend className="sr-only">{SPRINT_OP_LABEL[op]}</legend>
              <label className="inline-flex min-h-11 cursor-pointer items-center gap-2.5 text-[15px] font-medium">
                <input
                  type="checkbox"
                  checked={draft.ops[op].on}
                  onChange={(e) => editOp(op, { on: e.target.checked })}
                  className="size-5 cursor-pointer accent-text"
                />
                {SPRINT_OP_LABEL[op]}
              </label>
              {draft.ops[op].on && (
                <>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {FIELDS.map(({ key, label }) => (
                      <label key={key} className="flex min-w-0 flex-col gap-1.5">
                        <span className={note}>{label}</span>
                        <input
                          value={draft.ops[op][key]}
                          onChange={(e) => editOp(op, { [key]: e.target.value })}
                          inputMode="numeric"
                          autoComplete="off"
                          className={field}
                        />
                      </label>
                    ))}
                  </div>
                  {hint && <p className={`${note} mt-2`}>{hint}</p>}
                </>
              )}
            </fieldset>
          ))}
        </div>

        {error && (
          <p role="alert" className="text-[14px] font-medium text-accent-text">
            {error}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <button className={primary}>Start custom</button>
          <p className={note}>Custom runs don&apos;t count toward PBs.</p>
        </div>
      </form>
    </section>
  );
}

const card = "min-w-0 rounded-(--radius-lg) border border-line bg-surface";
const primary =
  "inline-flex h-11 flex-none cursor-pointer items-center rounded-(--radius-md) bg-text px-[26px] text-[15px] font-semibold text-bg hover:bg-text/90";
const segment =
  "h-[30px] cursor-pointer rounded-[6px] px-3.5 text-[13px] font-medium text-text-muted aria-pressed:bg-text aria-pressed:text-bg";
const mono = "font-mono text-[12px] tracking-[0.04em] text-text-muted uppercase";
const note = "text-[13px] leading-[18px] text-text-muted";
const field =
  "h-11 w-full min-w-0 rounded-(--radius-md) border border-rule bg-bg px-3 font-mono text-[15px] text-text tabular-nums hover:border-text-muted";
