import { DEFAULT_DAY_NAMES, DIETS, type DietKey, MAX_MEALS, emptyPlan } from "./types";

const BLOCKED = new Set(["__proto__", "constructor", "prototype"]);
const NON_PLAN_FIELDS = new Set(["clientId", "reason"]);

/**
 * Turns submitted form fields named with dotted paths (targets.high.protein) into a nested object.
 * Framework fields and the non-plan fields are skipped, and path segments that could pollute
 * object prototypes are rejected.
 */
export function formToObject(entries: Iterable<[string, FormDataEntryValue]>): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  for (const [key, value] of entries) {
    if (key.startsWith("$") || NON_PLAN_FIELDS.has(key) || typeof value !== "string") continue;
    const parts = key.split(".");
    if (parts.some((p) => p === "" || BLOCKED.has(p))) continue;
    let node = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const next = node[parts[i]];
      node = (typeof next === "object" && next !== null ? next : (node[parts[i]] = {})) as Record<string, unknown>;
    }
    node[parts[parts.length - 1]] = value;
  }
  return root;
}

/** The plan as the editor holds it: nested by path, every value a string. */
export type Values = Record<string, unknown>;

/** A plan as the editor's values. An unset optional number (water) is null in the plan and an empty field in the form. */
export const toStrings = (v: unknown): unknown =>
  v !== null && typeof v === "object"
    ? Object.fromEntries(Object.entries(v as Values).map(([k, x]) => [k, toStrings(x)]))
    : v === null
      ? ""
      : String(v);

/** The editor's values as dotted field paths (targets.high.protein) and their strings, as the form posts them. */
export function flattenValues(values: Values, prefix = ""): [string, string][] {
  return Object.entries(values).flatMap(([k, v]) =>
    v !== null && typeof v === "object"
      ? flattenValues(v as Values, prefix ? `${prefix}.${k}` : k)
      : ([[prefix ? `${prefix}.${k}` : k, String(v)]] as [string, string][]),
  );
}

/** The string at a dotted path, or "" when there is none. */
export function getAt(values: Values, path: string): string {
  let n: unknown = values;
  for (const p of path.split(".")) n = (n as Values)?.[p];
  return typeof n === "string" ? n : "";
}

/** The values with every pair set, at paths they already have. */
export function setAt(values: Values, ...pairs: [string, string][]): Values {
  const next = structuredClone(values);
  for (const [path, value] of pairs) {
    const parts = path.split(".");
    let n = next;
    for (let i = 0; i < parts.length - 1; i++) n = n[parts[i]] as Values;
    n[parts[parts.length - 1]] = value;
  }
  return next;
}

const BLANK = emptyPlan();
const isText = (path: string): boolean => typeof path.split(".").reduce<unknown>((n, p) => (n as Values | undefined)?.[p], BLANK) === "string";

/**
 * Whether a field differs from the saved plan, as saving would find: surrounding spaces do not count, and in a number
 * box 180.0 is 180. In a text box those are two texts.
 */
export function isEdited(saved: Values, values: Values, path: string): boolean {
  const a = getAt(saved, path).trim();
  const b = getAt(values, path).trim();
  return a !== b && (isText(path) || a === "" || b === "" || Number(a) !== Number(b));
}

type Get = (path: string) => string;

/** The coach's name for a day type as the form holds it, or the default while its box is empty. */
export const dayNameIn = (get: Get, day: DietKey): string => get(`days.${day}.name`).trim() || DEFAULT_DAY_NAMES[day];

/** Whether the third day type is shown; the first two always are. */
export const thirdDayOn = (get: Get): boolean => get("days.refeed.enabled") !== "false";

/** The day types with a tab. A hidden third day keeps its tab while it needs a fix, or the save would be blocked unseen. */
export const shownDays = (get: Get, hasError: (day: DietKey) => boolean): DietKey[] =>
  DIETS.filter((d) => d !== "refeed" || thirdDayOn(get) || hasError(d));

/** How many meals a day has, from the form's text: none while its box does not hold a number. */
export const mealCountIn = (get: Get, day: DietKey): number =>
  Math.min(Math.max(Math.trunc(Number(get(`targets.${day}.meals`))) || 0, 0), MAX_MEALS);
