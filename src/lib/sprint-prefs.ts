import { useMemo, useSyncExternalStore } from "react";
import type { SprintPaceAgainst, SprintPreset } from "@/lib/erudent";
import { DEFAULT_SPRINT_SETTINGS, validateSprintSettings, type SprintOp, type SprintSettings } from "@/lib/sprint";

export { parsePreset } from "@/lib/sprint-preset";

/**
 * The player's Sprint choices (custom settings, pace), kept in localStorage like preferences.ts.
 * They belong to this browser; the server validates the settings again when a run starts.
 */

export const SPRINT_SETTINGS_KEY = "erudent-sprint-custom";
export const SPRINT_PACE_KEY = "erudent-sprint-pace";

export type PaceChoice = "pb" | "avg10" | "off";

// ── Storage ──
const listeners = new Set<() => void>();
/** Values storage wouldn't take. They apply until the page reloads. */
const unsaved = new Map<string, string>();

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  window.addEventListener("storage", onChange); // another tab changed it
  return () => {
    listeners.delete(onChange);
    window.removeEventListener("storage", onChange);
  };
}

function read(key: string): string | null {
  const held = unsaved.get(key);
  if (held !== undefined) return held;
  try {
    return localStorage.getItem(key);
  } catch {
    return null; // storage blocked (some private windows)
  }
}

function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
    unsaved.delete(key);
  } catch {
    unsaved.set(key, value);
  }
  listeners.forEach((l) => l());
}

// ── Custom settings ──

export function parseCustomSettings(raw: string | null): SprintSettings | null {
  if (raw === null) return null;
  try {
    return validateSprintSettings(JSON.parse(raw));
  } catch {
    return null;
  }
}

export const readCustomSettings = (): SprintSettings | null => parseCustomSettings(read(SPRINT_SETTINGS_KEY));

/** Throws if the settings are invalid; never because of storage. */
export function saveCustomSettings(s: SprintSettings) {
  write(SPRINT_SETTINGS_KEY, JSON.stringify(validateSprintSettings(s)));
}

// ── Pace ──

export const parsePaceChoice = (raw: string | null): PaceChoice => (raw === "avg10" || raw === "off" ? raw : "pb");

export const readPaceChoice = (): PaceChoice => parsePaceChoice(read(SPRINT_PACE_KEY));

export const savePaceChoice = (c: PaceChoice) => write(SPRINT_PACE_KEY, c);

// ── The run to start ──

/** What a run races against. Custom runs have no PB. */
export function paceAgainst(preset: SprintPreset, choice: PaceChoice): SprintPaceAgainst | null {
  if (choice === "off" || (preset === "custom" && choice === "pb")) return null;
  return choice;
}

/** Custom without valid saved settings is the standard run. */
export function resolveSprintRun(
  preset: SprintPreset,
  custom: SprintSettings | null,
  choice: PaceChoice,
): { preset: SprintPreset; settings?: SprintSettings; against: SprintPaceAgainst | null } {
  if (preset === "custom" && custom) return { preset, settings: custom, against: paceAgainst(preset, choice) };
  return { preset: "zetamac", against: paceAgainst("zetamac", choice) };
}

// ── The custom form ──

const OPS: readonly SprintOp[] = ["add", "sub", "mul", "div"];

export const SPRINT_OP_LABEL: Record<SprintOp, string> = { add: "Add", sub: "Subtract", mul: "Multiply", div: "Divide" };

export type SprintOpDraft = { on: boolean; aMin: string; aMax: string; bMin: string; bMax: string };
export type SprintDraft = { durationSec: string; ops: Record<SprintOp, SprintOpDraft> };

/** An operation that's off gets the default ranges, ready for when it's turned on. */
export function toDraft(settings: SprintSettings): SprintDraft {
  const op = (key: SprintOp): SprintOpDraft => {
    const r = settings.ops[key] ?? DEFAULT_SPRINT_SETTINGS.ops[key]!;
    return {
      on: settings.ops[key] !== undefined,
      aMin: String(r.aMin),
      aMax: String(r.aMax),
      bMin: String(r.bMin),
      bMax: String(r.bMax),
    };
  };
  return {
    durationSec: String(settings.durationSec),
    ops: { add: op("add"), sub: op("sub"), mul: op("mul"), div: op("div") },
  };
}

/** Digits only. Anything else, blank included, is NaN, which validation refuses. */
function wholeNumber(text: string): number {
  const t = text.trim();
  return /^\d+$/.test(t) ? Number(t) : NaN;
}

/** A validateSprintSettings message as a sentence for players. */
function plainError(message: string): string {
  const text = message
    .replace(/^Sprint settings:?\s*/, "")
    .replace(/^durationSec\b(.*)$/, "duration$1 seconds")
    .replace(/^(add|sub|mul|div)[. ]/, (_, op: SprintOp) => `${SPRINT_OP_LABEL[op]}: `)
    .replace(/\b([ab])(Min|Max)\b/g, (_, n: string, end: string) => `${n === "a" ? "first" : "second"} number ${end.toLowerCase()}`);
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

/** Ranges of operations that are off aren't read. */
export function parseDraft(draft: SprintDraft): { settings: SprintSettings } | { error: string } {
  const ops: SprintSettings["ops"] = {};
  for (const key of OPS) {
    const d = draft.ops[key];
    if (!d.on) continue;
    ops[key] = {
      aMin: wholeNumber(d.aMin),
      aMax: wholeNumber(d.aMax),
      bMin: wholeNumber(d.bMin),
      bMax: wholeNumber(d.bMax),
    };
  }
  try {
    return { settings: validateSprintSettings({ durationSec: wholeNumber(draft.durationSec), ops }) };
  } catch (e) {
    return { error: plainError(e instanceof Error ? e.message : String(e)) };
  }
}

// ── Hooks ── (raw strings as snapshots, so they're stable; the server has none)

const onServer = () => null;
const settingsSnapshot = () => read(SPRINT_SETTINGS_KEY);
const paceSnapshot = () => read(SPRINT_PACE_KEY);

export function useCustomSettings(): SprintSettings | null {
  const raw = useSyncExternalStore(subscribe, settingsSnapshot, onServer);
  return useMemo(() => parseCustomSettings(raw), [raw]);
}

export function usePaceChoice(): PaceChoice {
  const raw = useSyncExternalStore(subscribe, paceSnapshot, onServer);
  return parsePaceChoice(raw);
}
