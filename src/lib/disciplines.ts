/**
 * Erudent's disciplines. Mirrors public.disciplines (supabase/migrations/*_disciplines.sql).
 *
 * To add one: append an entry here and insert its row in a new migration. Order matches
 * public.disciplines.sort_order. Branches that add disciplines in parallel should carry the same
 * full list (and each other's row migrations), so this file is identical on both and merges cleanly.
 *
 * `live` disciplines are playable. Others stay hidden unless their feature flag is on.
 * Flags are read from NEXT_PUBLIC_ env vars, written out literally so Next can inline them.
 */
export const DISCIPLINES = [
  { id: "math", name: "Mathematics", live: true },
  { id: "code", name: "Code", live: false },
  { id: "medicine", name: "Medicine", live: false },
] as const;

export type Discipline = (typeof DISCIPLINES)[number]["id"];

/** Feature flags for disciplines that aren't live yet. Default off. */
const FLAGS: Partial<Record<Discipline, boolean>> = {
  code: process.env.NEXT_PUBLIC_FEATURE_CODE === "1",
  medicine: process.env.NEXT_PUBLIC_FEATURE_MEDICINE === "1",
};

export const isDiscipline = (id: string): id is Discipline => DISCIPLINES.some((d) => d.id === id);

/** Live, or its feature flag is on. */
export const isDisciplineEnabled = (id: Discipline) =>
  DISCIPLINES.some((d) => d.id === id && (d.live || FLAGS[id] === true));

export const enabledDisciplines = () => DISCIPLINES.filter((d) => isDisciplineEnabled(d.id));
