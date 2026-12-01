import type { SprintPreset } from "@/lib/erudent";

// Apart from sprint-prefs.ts, whose hooks a server component (the /sprint page) can't import.

/** The preset in a URL. Anything but exactly "custom" is the standard run. */
export const parsePreset = (v: unknown): SprintPreset => (v === "custom" ? "custom" : "zetamac");
