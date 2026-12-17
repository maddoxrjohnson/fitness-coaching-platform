import { EXPECTATION_COUNT, NOTE_LINE_COUNT, type Plan, type StandardTextsContent } from "./types";

type TrackerKey = keyof StandardTextsContent["trackerNotes"];

/** One box of the standard texts by its path under `standardTexts.`: "expectations.2", "trackerNotes.log", "overview". */
export type StandardTextField = `expectations.${number}` | "disclaimer" | `trackerNotes.${TrackerKey}` | "overview" | `noteLines.${number}`;

/** Every box, in the sheet's order. */
export const STANDARD_TEXT_FIELDS: StandardTextField[] = [
  ...Array.from({ length: EXPECTATION_COUNT }, (_, i): StandardTextField => `expectations.${i}`),
  "disclaimer",
  "trackerNotes.log",
  "trackerNotes.meals",
  "trackerNotes.activity",
  "overview",
  ...Array.from({ length: NOTE_LINE_COUNT }, (_, i): StandardTextField => `noteLines.${i}`),
];

/** The text of one box. */
export function textAt(c: StandardTextsContent, field: StandardTextField): string {
  const [a, b] = field.split(".");
  if (a === "expectations" || a === "noteLines") return c[a][Number(b)] ?? "";
  if (a === "trackerNotes") return c.trackerNotes[b as TrackerKey];
  return c[a as "disclaimer" | "overview"];
}

/** Sets the text of one box in place. */
export function setText(c: StandardTextsContent, field: StandardTextField, text: string): void {
  const [a, b] = field.split(".");
  if (a === "expectations" || a === "noteLines") c[a][Number(b)] = text;
  else if (a === "trackerNotes") c.trackerNotes[b as TrackerKey] = text;
  else c[a as "disclaimer" | "overview"] = text;
}

/** Texts built box by box, say from the plan form's values. */
export function textsFrom(read: (field: StandardTextField) => string): StandardTextsContent {
  const c: StandardTextsContent = {
    expectations: Array.from({ length: EXPECTATION_COUNT }, () => ""),
    disclaimer: "",
    trackerNotes: { log: "", meals: "", activity: "" },
    overview: "",
    noteLines: Array.from({ length: NOTE_LINE_COUNT }, () => ""),
  };
  for (const f of STANDARD_TEXT_FIELDS) setText(c, f, read(f));
  return c;
}

/** The texts with every empty box (spaces only counts as empty) filled from the defaults; boxes with text are kept. */
export function fillEmptyFromDefaults<T extends StandardTextsContent>(texts: T, defaults: StandardTextsContent): T {
  const next = structuredClone(texts);
  for (const f of STANDARD_TEXT_FIELDS) if (textAt(next, f).trim() === "") setText(next, f, textAt(defaults, f));
  return next;
}

/** The texts with one box set to its default, whatever it held (not named use..., which React would take for a hook). */
export function applyDefault<T extends StandardTextsContent>(texts: T, defaults: StandardTextsContent, field: StandardTextField): T {
  const next = structuredClone(texts);
  setText(next, field, textAt(defaults, field));
  return next;
}

/**
 * What the change list cannot say by itself about the standard texts: when the app starts writing them, what is typed
 * in those boxes on the sheet is replaced, empty boxes included. One line then, nothing otherwise.
 */
export function standardTextsWarnings(before: Plan, after: Plan): string[] {
  return after.standardTexts.managed && !before.standardTexts.managed
    ? ["The expectations, disclaimer, Daily Tracker note boxes and the day tabs' overview and notes on the sheet are replaced by these at the next Update sheet, empty boxes included."]
    : [];
}
