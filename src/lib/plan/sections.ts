import { flattenValues, getAt, sameValue } from "./form";
import type { PlanMode } from "./types";

/** The plan editor's collapsible sections, in on-screen order. */
export const SECTIONS = ["meals", "rotation", "training", "supplements", "dayNotes", "dashboard", "standardTexts", "cardio"] as const;
export type SectionId = (typeof SECTIONS)[number];

const TITLES: Record<SectionId, string> = {
  meals: "Meals and macros",
  rotation: "Weekly rotation",
  training: "Training",
  supplements: "Supplements",
  dayNotes: "Day notes and water",
  dashboard: "Dashboard details",
  standardTexts: "Standard texts",
  cardio: "Cardio and steps",
};

/** A section's heading; the meals section holds only the targets in a macros-only plan. */
export const sectionTitle = (id: SectionId, mode: PlanMode): string => (id === "meals" && mode === "macros" ? "Macros" : TITLES[id]);

// The first matching prefix wins: the free meal is edited beside the macro targets, the rest of `dashboard.` is its own section.
const PREFIXES: [string, SectionId][] = [
  ["days.", "meals"],
  ["meals.", "meals"],
  ["targets.", "meals"],
  ["intra.", "meals"],
  ["dashboard.freeMeal.", "meals"],
  ["rotation.", "rotation"],
  ["training.", "training"],
  ["supplements.", "supplements"],
  ["dayNotes.", "dayNotes"],
  ["dashboard.", "dashboard"],
  ["standardTexts.", "standardTexts"],
  ["cardio.", "cardio"],
];

/** The section that holds a field path, or null for a path no section shows. */
export function sectionOf(path: string): SectionId | null {
  if (path === "mode") return "meals";
  return PREFIXES.find(([prefix]) => path.startsWith(prefix))?.[1] ?? null;
}

/** The sections holding a value that differs from the saved one, compared as the per-field edited mark does. */
export function editedSections(saved: Record<string, unknown>, values: Record<string, unknown>): Set<SectionId> {
  const paths = new Set([...flattenValues(values), ...flattenValues(saved)].map(([path]) => path));
  const out = new Set<SectionId>();
  for (const path of paths) {
    const id = sectionOf(path);
    if (id && !out.has(id) && !sameValue(getAt(saved, path), getAt(values, path))) out.add(id);
  }
  return out;
}

/** The sections holding a field with an error, in on-screen order. */
export function errorSections(errors: Record<string, string>): SectionId[] {
  const ids = new Set(Object.keys(errors).map(sectionOf));
  return SECTIONS.filter((id) => ids.has(id));
}

/** Section titles as a sentence lists them: "A", "A and B", "A, B and C". */
export function listTitles(ids: readonly SectionId[], mode: PlanMode): string {
  const titles = ids.map((id) => sectionTitle(id, mode));
  return titles.length < 2 ? (titles[0] ?? "") : `${titles.slice(0, -1).join(", ")} and ${titles[titles.length - 1]}`;
}

/** Whether a meal day type's tab holds an error: its name, targets, meals or free meal. */
export function dayHasError(errors: Record<string, string>, day: string): boolean {
  return Object.keys(errors).some(
    (k) => k.startsWith(`days.${day}.`) || k.startsWith(`targets.${day}.`) || k.startsWith(`meals.${day}.`) || k === `dashboard.freeMeal.${day}`,
  );
}

/**
 * What a save that found errors shows: every section with an error opens, and when the meals section has one but the
 * shown day tab does not, the first tab (of those on screen) that does.
 */
export function revealTarget<D extends string>(errors: Record<string, string>, activeDay: D, days: readonly D[]): { open: SectionId[]; day: D } {
  const open = errorSections(errors);
  const day =
    open.includes("meals") && !dayHasError(errors, activeDay) ? (days.find((d) => dayHasError(errors, d)) ?? activeDay) : activeDay;
  return { open, day };
}
