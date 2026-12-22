import { DIETS, type DietKey, MAX_MEALS, type Plan, SLOTS } from "../plan/types";
import { plural } from "../plural";
import { DAY_TAB, mealFirstRow, slotRowShown } from "./day-tab-cells";
import { type GridRange, rangeKey } from "./protection";
import type { SheetsRequest } from "./sheet-write";

/**
 * The custom formula of the app's own conditional-format rule on a day tab, the one that highlights the food rows
 * changed since the client's last check-in. It is always true, so the rule colours every cell it applies to; the
 * text is how the app (and the coach, in Format > Conditional formatting) tells this rule from any other.
 */
export const HIGHLIGHT_MARKER = '=N("changed since last check-in")=0';
/**
 * The fill of a changed food row: a stronger blue than the plan editor's "changed" colour (#EAEEFC), which can hardly be
 * told from the sheet's own cells (#F1F3EE).
 */
export const HIGHLIGHT_FILL = "#C9D5FF";

/** The highlighted columns of a food row: C (food) to E (unit), zero-based and end exclusive. */
export const FIRST_COLUMN = 2;
export const END_COLUMN = 5;

/** A conditional-format rule as the Sheets API reads and writes it; only what the app's rule uses is typed. */
export type ConditionalFormatRule = {
  ranges?: GridRange[];
  booleanRule?: {
    condition?: { type?: string; values?: { userEnteredValue?: string }[] };
    format?: { backgroundColor?: { red?: number; green?: number; blue?: number; alpha?: number } } & Record<string, unknown>;
  };
  gradientRule?: unknown;
};

/** A "#RRGGBB" colour as the Sheets API's 0-1 floats. */
const rgb = (hex: string) => ({ red: parseInt(hex.slice(1, 3), 16) / 255, green: parseInt(hex.slice(3, 5), 16) / 255, blue: parseInt(hex.slice(5, 7), 16) / 255 });

/**
 * The 1-based rows of each day tab whose food row shows something different in `current` than in `base`: the food
 * in C or the amount in D, as `slotRowShown` gives them, for every slot of the meals `current` has in use. Rows of
 * meals past `current`'s meal count are never counted: the template's own conditional formats hide them, so a
 * highlight there would only show an empty coloured block. A row blank in both is never counted, nor are food-bank
 * macro changes (only what the row shows). A meal still in use whose food was removed still counts. Rows are in
 * ascending order.
 */
export function changedFoodRows(base: Plan, current: Plan): Record<DietKey, number[]> {
  const out = {} as Record<DietKey, number[]>;
  for (const day of DIETS) {
    out[day] = [];
    for (let n = 1; n <= Math.min(current.targets[day].meals, MAX_MEALS); n++) {
      SLOTS.forEach((slot, i) => {
        const was = slotRowShown(base, day, n, slot);
        const now = slotRowShown(current, day, n, slot);
        if (was.food !== now.food || was.amount !== now.amount) out[day].push(mealFirstRow(n) + i);
      });
    }
  }
  return out;
}

/** Rows (1-based, ascending) as runs of adjacent rows, each a C:E GridRange on `sheetId`. */
function rowRanges(sheetId: number, rows: readonly number[]): GridRange[] {
  const ranges: GridRange[] = [];
  for (const row of rows) {
    const last = ranges.at(-1);
    if (last && last.endRowIndex === row - 1) last.endRowIndex = row;
    else ranges.push({ sheetId, startRowIndex: row - 1, endRowIndex: row, startColumnIndex: FIRST_COLUMN, endColumnIndex: END_COLUMN });
  }
  return ranges;
}

/** Whether a conditional-format rule is the app's change highlight: a custom formula that is exactly the marker. */
export function isAppHighlightRule(rule: ConditionalFormatRule): boolean {
  const c = rule.booleanRule?.condition;
  return c?.type === "CUSTOM_FORMULA" && c.values?.length === 1 && c.values[0].userEnteredValue === HIGHLIGHT_MARKER;
}

/**
 * The batchUpdate requests that set each day tab's change highlight: on every tab in `DAY_TAB`, delete each of the
 * app's rules found in `existingRulesByTab` (the tab's conditional formats as read, so a rule's index is its
 * position), highest index first so the lower indexes still hold; then, when the tab has changed rows, add one rule
 * last, at the index just past the tab's remaining rules (given explicitly, not left to Google's default). The first
 * matching rule wins, so the template's own rules keep priority: the ones that hide meals past the day's count and
 * the rotation tags. The new rule covers C:E of the `changed` rows, adjacent rows merged into one range, with the
 * highlight fill and nothing else. Other rules are left alone. A day tab the file lacks throws.
 */
export function highlightRequests(tabIds: Record<string, number>, existingRulesByTab: Record<string, readonly ConditionalFormatRule[]>, changed: Record<DietKey, readonly number[]>): SheetsRequest[] {
  const requests: SheetsRequest[] = [];
  for (const day of DIETS) {
    const tab = DAY_TAB[day];
    const sheetId = tabIds[tab];
    if (sheetId === undefined) throw new Error(`the file has no "${tab}" tab to highlight`);
    const existing = existingRulesByTab[tab] ?? [];
    const mine = existing.flatMap((rule, index) => (isAppHighlightRule(rule) ? [index] : []));
    for (const index of mine.reverse()) requests.push({ deleteConditionalFormatRule: { sheetId, index } });
    if (changed[day].length === 0) continue;
    requests.push({
      addConditionalFormatRule: {
        index: existing.length - mine.length,
        rule: { ranges: rowRanges(sheetId, changed[day]), booleanRule: { condition: { type: "CUSTOM_FORMULA", values: [{ userEnteredValue: HIGHLIGHT_MARKER }] }, format: { backgroundColor: rgb(HIGHLIGHT_FILL) } } },
      },
    });
  }
  return requests;
}

/** Whether a colour as read is the highlight fill: Google may round the floats, and leaves out a 0. */
function isHighlightFill(c: { red?: number; green?: number; blue?: number } | undefined): boolean {
  const want = rgb(HIGHLIGHT_FILL);
  return !!c && (["red", "green", "blue"] as const).every((k) => Math.abs((c[k] ?? 0) - want[k]) < 0.5 / 255);
}

/** A value as one comparable string: object keys sorted, numbers rounded to 6 places (Google may round the floats). */
function stable(v: unknown): string {
  if (typeof v === "number") return String(Math.round(v * 1e6) / 1e6);
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v) ?? "undefined";
}

/** A rule as one comparable key: its ranges with Google's left-out zeros filled in (`rangeKey`), the rest `stable`. */
const ruleKey = (rule: ConditionalFormatRule) => stable({ ...rule, ranges: (rule.ranges ?? []).map(rangeKey) });

/**
 * Read-back check of the change highlight. Each day tab in `rulesByTab` (its conditional formats as read after the
 * write, with its sheet id) must hold:
 * - the same other rules as `rulesBefore` (the tab's rules as read before the write), the app's left out: same count,
 *   order, conditions, ranges and formats. A rule added in the sheet between that read and the write would shift the
 *   indexes the deletes were built from, so a delete could take out one of the template's rules; this catches it.
 * - exactly one app rule, on exactly the C:E runs of its `changed` rows, with the highlight fill, as the tab's last
 *   rule; or none at all when no row changed.
 * Returns the problems found, at most one per tab for each of the two; empty means all is as written.
 */
export function highlightProblems(
  rulesByTab: Record<string, { sheetId: number; rules: readonly ConditionalFormatRule[] }>,
  changed: Record<DietKey, readonly number[]>,
  rulesBefore: Record<string, readonly ConditionalFormatRule[]>,
): string[] {
  const problems: string[] = [];
  for (const day of DIETS) {
    const tab = DAY_TAB[day];
    const read = rulesByTab[tab];
    if (!read) {
      problems.push(`tab "${tab}" was not read back for its change highlight`);
      continue;
    }
    const others = (rules: readonly ConditionalFormatRule[]) => rules.filter((r) => !isAppHighlightRule(r)).map(ruleKey);
    const [was, now] = [others(rulesBefore[tab] ?? []), others(read.rules)];
    if (was.length !== now.length || was.some((k, i) => k !== now[i])) problems.push(`tab "${tab}"'s other conditional formats changed during the update (${was.length === now.length ? `${was.length} before and after, changed or reordered` : `${was.length} before, ${now.length} after`})`);

    const mine = read.rules.filter(isAppHighlightRule);
    if (changed[day].length === 0) {
      if (mine.length > 0) problems.push(`tab "${tab}" still has a change highlight, but no food row changed`);
      continue;
    }
    if (mine.length !== 1) {
      problems.push(`tab "${tab}" has ${mine.length} change highlights, not one`);
      continue;
    }
    const want = rowRanges(read.sheetId, changed[day]).map(rangeKey).sort();
    const have = (mine[0].ranges ?? []).map(rangeKey).sort();
    if (want.join() !== have.join()) problems.push(`tab "${tab}" highlights other cells than the ${plural(changed[day].length, "changed food row")}`);
    else if (!isHighlightFill(mine[0].booleanRule?.format?.backgroundColor)) problems.push(`tab "${tab}" has its change highlight in the wrong colour`);
    else if (read.rules.at(-1) !== mine[0]) problems.push(`tab "${tab}" has its change highlight before other rules, not last`);
  }
  return problems;
}
