import { a1, forEachCell, gridRange } from "./a1";
import { type ConditionalFormatRule, isAppHighlightRule } from "./highlight";
import type { BandProps, Border, Borders, ColorStyle, RestyleCell, RestyleSheet, RestyleTextFormat, Rgb, Side, TextRun } from "./restyle-read";
import {
  type FillPlan, type Font, FONT_KEYS, OLD_HAND_HIGHLIGHT, RESTYLE_MAP, type Theme, colourOf, fontName, isFoodSlotCell, isUnmapped, newFillOf, planBorder, planFill, planFont, planText,
  rgbOf, rowText, runFormatName, sameFontPart, styleOf,
} from "./restyle-rules";
import type { SheetsRequest } from "./sheet-write";

/** The restyle of one client tab: its cells, conditional formats, tab colour, charts and banding by `RESTYLE_MAP`. Pure. */

/** One distinct thing found and what it becomes ("unchanged", or "unmapped" when it stops the plan), with how many. */
export type RestyleChange = { from: string; to: string; count: number };
export type RestyleTabReport = {
  tab: string;
  fills: RestyleChange[];
  text: RestyleChange[];
  borders: RestyleChange[];
  fonts: RestyleChange[];
  runs: RestyleChange[];
  conditional: RestyleChange[];
  charts: RestyleChange[];
  banding: RestyleChange[];
  tabColor: RestyleChange[];
  /** Cells whose format (or runs) the plan writes. */
  cellsChanged: number;
  /** Cells with a value or a fill and no font of their own: they show the sheet's default font. */
  absentFontCells: number;
};

/** Counts of distinct finds, "from" to "to". */
class Tally {
  private counts = new Map<string, RestyleChange>();
  add(from: string, to: string) {
    const key = `${from}\u0000${to}`;
    const c = this.counts.get(key);
    if (c) c.count++;
    else this.counts.set(key, { from, to, count: 1 });
  }
  list = () => [...this.counts.values()].sort((a, b) => b.count - a.count);
}

/** Unmapped finds grouped by tab and what, with the cells (or rules) where they are. */
class Misses {
  private found = new Map<string, string[]>();
  add(tab: string, what: string, where: string) {
    const key = `${tab}: ${what}`;
    (this.found.get(key) ?? this.found.set(key, []).get(key)!).push(where);
  }
  list = () => [...this.found].map(([key, at]) => `${key} at ${at.slice(0, 10).join(", ")}${at.length > 10 ? ` and ${at.length - 10} more` : ""}`);
}

/**
 * The masked fields a cell write may set; nothing else is ever in an `updateCells` mask (bar the words and the logo).
 * The only other cell field the plan writes is `WRAP_FIELD`, by `repeatCell` on the Logbook's exercise names.
 */
export const CELL_FORMAT_FIELDS = [
  "userEnteredFormat.backgroundColorStyle",
  "userEnteredFormat.textFormat.foregroundColorStyle",
  "userEnteredFormat.textFormat.fontFamily",
  "userEnteredFormat.textFormat.fontSize",
  "userEnteredFormat.textFormat.bold",
  "userEnteredFormat.textFormat.italic",
  "userEnteredFormat.borders",
] as const;
type FormatField = (typeof CELL_FORMAT_FIELDS)[number];

/** A cell's masked fields as they are, with the plan's changes over them; `changed` names the ones that change. */
type CellTarget = { values: Partial<Record<FormatField, unknown>>; changed: Set<FormatField> };

/** At most this many rows, and cells, per `updateCells`. */
const CHUNK_ROWS = 200;
const CHUNK_CELLS = 2500;

/** The masked fields as read, the Style colours as read (or the old field's colour as a Style). */
function currentFields(cell: RestyleCell): Partial<Record<FormatField, unknown>> {
  const f = cell.userEnteredFormat ?? {};
  const t = f.textFormat ?? {};
  const v: Partial<Record<FormatField, unknown>> = {
    "userEnteredFormat.backgroundColorStyle": f.backgroundColorStyle ?? (f.backgroundColor ? { rgbColor: f.backgroundColor } : undefined),
    "userEnteredFormat.textFormat.foregroundColorStyle": t.foregroundColorStyle ?? (t.foregroundColor ? { rgbColor: t.foregroundColor } : undefined),
    "userEnteredFormat.textFormat.fontFamily": t.fontFamily,
    "userEnteredFormat.textFormat.fontSize": t.fontSize,
    "userEnteredFormat.textFormat.bold": t.bold,
    "userEnteredFormat.textFormat.italic": t.italic,
    "userEnteredFormat.borders": f.borders,
  };
  return v;
}

/** The cell data for `fields` (a masked field left out of the cell is cleared, so only absent fields are left out). */
function cellData(values: Partial<Record<FormatField, unknown>>, fields: readonly FormatField[]): Record<string, unknown> {
  const format: Record<string, unknown> = {};
  const text: Record<string, unknown> = {};
  for (const field of fields) {
    const value = values[field];
    if (value === undefined) continue;
    const key = field.split(".").pop()!;
    if (field.startsWith("userEnteredFormat.textFormat.")) text[key] = value;
    else format[key] = value;
  }
  if (Object.keys(text).length > 0) format.textFormat = text;
  return Object.keys(format).length > 0 ? { userEnteredFormat: format } : {};
}

/**
 * A tab's plan. `units` are its requests in groups that must land in one batch: a chunk of cell writes with the run
 * and word writes for its cells (so a re-run after a part-way failure never plans runs against a fill already
 * changed), or a single request.
 */
type TabPlan = { report: RestyleTabReport; units: SheetsRequest[][]; misses: Misses; words: string[]; otherYellow: string[]; cells: Map<string, RestyleCell> };

/**
 * A rule's condition as Google accepts it on a write. Rules from the Excel original compare a cell to a word with a
 * number condition ("NUMBER_EQ" "High": the rotation tags); Google keeps and applies them but refuses to take one
 * back ("Invalid ConditionValue.userEnteredValue: High for ConditionType: NUMBER_EQ"). Written as a formula
 * (`="High"`) it is accepted and compares the same value, so only how the word is written changes. Only a plain word
 * is rewritten (no digit, not TRUE/FALSE): Google reads "50%", "1,000" or a date as a number, and quoting one would
 * turn it into text and change what the rule matches, so anything else is sent as read and a refusal stays visible.
 */
export function conditionWritable(condition: unknown): unknown {
  const c = condition as { type?: unknown; values?: { userEnteredValue?: unknown }[] } | undefined;
  if (!c || typeof c.type !== "string" || !c.type.startsWith("NUMBER_") || !Array.isArray(c.values)) return condition;
  const plainWord = (v: string) => v.trim() !== "" && !/\d/.test(v) && !/^\s*(true|false)\s*$/i.test(v);
  const values = c.values.map((v) => {
    const u = v?.userEnteredValue;
    if (typeof u !== "string" || u.startsWith("=") || !plainWord(u)) return v;
    return { ...v, userEnteredValue: `="${u.replaceAll('"', '""')}"` };
  });
  return { ...c, values };
}

/**
 * The parts of a conditional rule's format Google accepts on a write; a read can carry more (font, borders), which
 * Google never draws. Underline is refused too (tested, even `false`), though Sheets draws it: a rule that has it
 * stops the plan (`planTab`) rather than losing it.
 */
const CONDITIONAL_FORMAT_KEYS = ["backgroundColor", "backgroundColorStyle"] as const;
const CONDITIONAL_TEXT_KEYS = ["bold", "italic", "strikethrough", "foregroundColor", "foregroundColorStyle"] as const;
function conditionalFormatWritable(format: Record<string, unknown> & { textFormat?: Record<string, unknown> }): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of CONDITIONAL_FORMAT_KEYS) if (format[k] !== undefined) out[k] = format[k];
  const text: Record<string, unknown> = {};
  for (const k of CONDITIONAL_TEXT_KEYS) if (format.textFormat?.[k] !== undefined) text[k] = format.textFormat[k];
  if (Object.keys(text).length > 0) out.textFormat = text;
  return out;
}

/** What the parts of a tab's plan share: the tab, and where each counts its finds (`t`) and names what is unmapped. */
type TabContext = {
  tab: string;
  sheetId: number;
  theme: Theme;
  /** The sheet's default font today, for a cell or run with none of its own. */
  defaultFamily: string | undefined;
  defaultSize: number;
  t: Record<"fills" | "text" | "borders" | "fonts" | "runs" | "conditional" | "charts" | "banding" | "tabColor", Tally>;
  misses: Misses;
};

/** A cell whose format the plan writes, and where it is. */
type PlannedCell = { row: number; column: number; target: CellTarget };

/**
 * One cell against the rules, or null for a cell with nothing to plan (or a fill the guide doesn't cover). `target` is
 * null when something in the cell is unmapped; `runs` are its rich-text runs after, when any changes; `absentFont`
 * says it shows the sheet's default font.
 */
function planCell(ctx: TabContext, cell: RestyleCell, at: string, foodSlot: boolean): { target: CellTarget | null; runs: TextRun[] | null; absentFont: boolean } | null {
  const { tab, theme, t, defaultFamily, defaultSize } = ctx;
  // A format holding only a wrap (read for the Logbook's layout) counts as none, so an empty wrapped cell is skipped.
  const f = cell.userEnteredFormat && Object.keys(cell.userEnteredFormat).some((k) => k !== "wrapStrategy") ? cell.userEnteredFormat : undefined;
  const hasValue = cell.userEnteredValue !== undefined;
  if (!f && !hasValue && !cell.textFormatRuns) return null;
  const values = currentFields(cell);
  const changed = new Set<FormatField>();
  const set = (field: FormatField, value: unknown) => {
    values[field] = value;
    changed.add(field);
  };
  let missed = false;
  const miss = (what: string) => {
    ctx.misses.add(tab, what, at);
    missed = true;
  };

  // Fill.
  const fill = colourOf(theme, f?.backgroundColorStyle, f?.backgroundColor);
  const fillPlan = planFill(fill, tab, foodSlot);
  if (isUnmapped(fillPlan)) {
    miss(fillPlan.unmapped);
    t.fills.add(fill!, "unmapped");
    return null;
  }
  const newFill = newFillOf(fillPlan);
  t.fills.add(fill === OLD_HAND_HIGHLIGHT ? `${fill} (old hand highlight)` : (fill ?? "no fill"), newFill === fill ? "unchanged" : newFill!);
  if (newFill !== fill) set("userEnteredFormat.backgroundColorStyle", styleOf(newFill!));

  // Text colour: absent reads as black, and is only given one where the cell shows text or a fill.
  const tf = f?.textFormat ?? {};
  const textRead = colourOf(theme, tf.foregroundColorStyle, tf.foregroundColor);
  if (textRead !== undefined || hasValue || fill !== undefined) {
    const text = textRead ?? "#000000";
    const next = planText(text, fill, fillPlan);
    const label = `${textRead ?? "#000000 (absent)"} on ${fill ?? "no fill"}`;
    if (isUnmapped(next)) {
      miss(next.unmapped);
      t.text.add(label, "unmapped");
    } else if (textRead === undefined && next === "#000000") {
      t.text.add(label, "unchanged");
    } else {
      t.text.add(label, next === textRead ? "unchanged" : next);
      if (next !== textRead) set("userEnteredFormat.textFormat.foregroundColorStyle", styleOf(next));
    }
  }

  // Font.
  const font: Font = { fontFamily: tf.fontFamily, fontSize: tf.fontSize, bold: tf.bold, italic: tf.italic };
  // No font of its own: the sheet default shows, and is mapped like any font where there is something to see.
  const shown = font.fontFamily === undefined && (hasValue || fill !== undefined);
  const effective = shown && defaultFamily !== undefined ? { ...font, fontFamily: defaultFamily } : font;
  const label = fontName(shown ? { ...font, fontFamily: `(default ${defaultFamily ?? "unknown"})` } : font);
  const nextFont = planFont(effective, defaultSize);
  if (isUnmapped(nextFont)) {
    miss(nextFont.unmapped);
    t.fonts.add(label, "unmapped");
  } else if (nextFont === null) {
    if (f?.textFormat || hasValue) t.fonts.add(label, "unchanged");
  } else {
    t.fonts.add(label, fontName(nextFont));
    for (const key of FONT_KEYS) if (nextFont[key] !== font[key]) set(`userEnteredFormat.textFormat.${key}`, nextFont[key]);
  }

  // Borders: every side as read, colours mapped; style and width kept.
  if (f?.borders) {
    const borders: Borders = {};
    let bordersChanged = false;
    for (const [side, b] of Object.entries(f.borders) as [Side, Border][]) {
      const p = planBorder(theme, b);
      if (isUnmapped(p)) {
        miss(p.unmapped);
        t.borders.add(p.unmapped.replace(/^border /, ""), "unmapped");
        borders[side] = b;
        continue;
      }
      t.borders.add(p.from, p.to);
      borders[side] = p.border;
      if (p.to !== "unchanged") bordersChanged = true;
    }
    if (bordersChanged) set("userEnteredFormat.borders", borders);
  }

  // Rich-text runs: a run with its own colour or font gets the same rules; nothing is added to a run.
  const cellFontAfter: Font = nextFont && !isUnmapped(nextFont) ? nextFont : effective;
  const runs = cell.textFormatRuns ? planRuns(ctx, cell.textFormatRuns, fill, fillPlan, effective, cellFontAfter, miss) : null;
  return { target: missed ? null : { values, changed }, runs, absentFont: shown };
}

/**
 * A cell's runs after the restyle, or null when none changes. `cellFont` is the cell's font today (its default
 * family filled in), `cellFontAfter` the cell's font after. A run with its own colour gets the text rules; a run
 * with its own family, or with its own size, bold or italic on an Oswald cell (whose size and weight the mapping
 * changes), gets the font rules through the keys it already has. Every distinct run format is tallied.
 */
function planRuns({ theme, t, defaultSize }: TabContext, runs: TextRun[], fill: string | undefined, fillPlan: FillPlan, cellFont: Font, cellFontAfter: Font, miss: (what: string) => void): TextRun[] | null {
  let any = false;
  const oswaldCell = cellFont.fontFamily?.toLowerCase() === RESTYLE_MAP.fonts.oswald.toLowerCase();
  const out = runs.map((run) => {
    const format = run.format;
    if (!format) {
      // A run with no format of its own (Sheets leaves out the empty object) is still listed, as plain.
      t.runs.add(`${runFormatName({})} on ${fill ?? "no fill"}`, "unchanged");
      return run;
    }
    const linked = format.link !== undefined;
    const next: RestyleTextFormat = { ...format };
    let runMissed = false;
    // On a linked run, the link styling Sheets adds (underline, link blue) stays as it is.
    if (!linked && (format.foregroundColorStyle !== undefined || format.foregroundColor !== undefined)) {
      const colour = colourOf(theme, format.foregroundColorStyle, format.foregroundColor) ?? "#000000";
      const to = planText(colour, fill, fillPlan);
      if (isUnmapped(to)) {
        miss(`run ${to.unmapped}`);
        runMissed = true;
      } else if (to !== colour) {
        if (format.foregroundColorStyle !== undefined) next.foregroundColorStyle = styleOf(to);
        if (format.foregroundColor !== undefined) next.foregroundColor = rgbOf(to);
      }
    }
    const ownSizeOrWeight = format.fontSize !== undefined || format.bold !== undefined || format.italic !== undefined;
    if (format.fontFamily !== undefined || (oswaldCell && ownSizeOrWeight)) {
      const today = Object.fromEntries(FONT_KEYS.map((k) => [k, format[k] ?? cellFont[k]])) as Font;
      const font = planFont(today, defaultSize);
      // The font the run shows after: its own keys as planned, the rest from the cell after.
      const shown = (target: Font | null) => Object.fromEntries(FONT_KEYS.map((k) => [k, format[k] !== undefined ? (target ?? today)[k] : cellFontAfter[k]])) as Font;
      if (isUnmapped(font)) {
        miss(`run ${font.unmapped}`);
        runMissed = true;
      } else {
        const want = font ?? today;
        // Keys the run has take the new font; a key it lacks follows the cell, and must already end up right.
        const lacking = FONT_KEYS.filter((k) => !sameFontPart(k, shown(font)[k], want[k]));
        if (lacking.length > 0) {
          miss(`run font ${fontName(today)} would need ${lacking.join(", ")} added to the run`);
          runMissed = true;
        } else if (font !== null) {
          for (const k of FONT_KEYS) if (format[k] !== undefined && format[k] !== font[k]) (next as Record<string, unknown>)[k] = font[k];
        }
      }
    }
    const changed = JSON.stringify(next) !== JSON.stringify(format);
    if (changed) any = true;
    t.runs.add(`${runFormatName(format)} on ${fill ?? "no fill"}`, runMissed ? "unmapped" : changed ? runFormatName(next) : "unchanged");
    return { ...run, format: next };
  });
  return any ? out : null;
}

/**
 * The tab's cell writes, in groups that must each land in one batch: the format writes in row chunks over the changed
 * cells' columns, each with its cells' text writes, then a group for each text write left.
 */
function cellUnits(sheetId: number, cells: Map<string, RestyleCell>, targets: Map<string, PlannedCell>, textWrites: Map<string, SheetsRequest>): SheetsRequest[][] {
  type Chunk = PlannedCell[];
  const changedCells = [...targets.values()].sort((a, b) => a.row - b.row || a.column - b.column);
  const chunks: Chunk[] = [];
  for (const c of changedCells) {
    const last = chunks.at(-1);
    if (last && Math.floor(c.row / CHUNK_ROWS) === Math.floor(last[0].row / CHUNK_ROWS)) last.push(c);
    else chunks.push([c]);
  }
  const split = (chunk: Chunk): Chunk[] => {
    const rows = chunk.at(-1)!.row - chunk[0].row + 1;
    const columns = Math.max(...chunk.map((c) => c.column)) - Math.min(...chunk.map((c) => c.column)) + 1;
    if (rows <= 1 || rows * columns <= CHUNK_CELLS) return [chunk];
    const middle = chunk[0].row + Math.floor(rows / 2);
    return [...split(chunk.filter((c) => c.row < middle)), ...split(chunk.filter((c) => c.row >= middle))];
  };
  const units: SheetsRequest[][] = [];
  for (const chunk of chunks.flatMap(split)) {
    const r1 = chunk[0].row;
    const r2 = chunk.at(-1)!.row;
    const c1 = Math.min(...chunk.map((c) => c.column));
    const c2 = Math.max(...chunk.map((c) => c.column));
    const fields = CELL_FORMAT_FIELDS.filter((field) => chunk.some((c) => c.target.changed.has(field)));
    const rows = [];
    for (let r = r1; r <= r2; r++) {
      const values = [];
      for (let c = c1; c <= c2; c++) {
        const at = a1(c, r);
        const planned = targets.get(at)?.target.values;
        const cell = cells.get(at);
        values.push(cellData(planned ?? (cell ? currentFields(cell) : {}), fields));
      }
      rows.push({ values });
    }
    const unit: SheetsRequest[] = [{
      updateCells: {
        range: { sheetId, startRowIndex: r1, endRowIndex: r2 + 1, startColumnIndex: c1, endColumnIndex: c2 + 1 },
        rows,
        fields: fields.join(","),
      },
    }];
    // The run and word writes of this chunk's cells go in the same batch as it.
    for (const c of chunk) {
      const text = textWrites.get(a1(c.column, c.row));
      if (text) unit.push(text);
    }
    units.push(unit);
  }
  for (const [at, text] of textWrites) if (!targets.has(at)) units.push([text]);
  return units;
}

/** Conditional format rules: only their colours. */
function conditionalFormatRequests({ tab, sheetId, theme, t, misses }: TabContext, sheet: RestyleSheet): SheetsRequest[] {
  const requests: SheetsRequest[] = [];
  (sheet.conditionalFormats ?? []).forEach((rule, index) => {
    const where = `conditional format ${index + 1}`;
    // The app's change highlight (Update sheet's own rule) is left exactly as it is; its index is skipped, not removed.
    // Recognised by its marker formula alone, whatever its fill, as Update sheet's `highlightRequests` deletes it.
    if (isAppHighlightRule(rule as ConditionalFormatRule)) return void t.conditional.add("change highlight", "unchanged");
    if (!rule.booleanRule) {
      misses.add(tab, "a colour-scale conditional format", where);
      t.conditional.add(where, "unmapped");
      return;
    }
    const format = rule.booleanRule.format ?? {};
    const tf = format.textFormat ?? {};
    const bg = colourOf(theme, format.backgroundColorStyle, format.backgroundColor);
    const fg = colourOf(theme, tf.foregroundColorStyle, tf.foregroundColor);
    const label = `${bg ?? "no fill"} / ${fg ?? "no text colour"}`;
    if (bg === undefined && fg === undefined) return void t.conditional.add(label, "unchanged");
    const fillPlan = planFill(bg, tab);
    if (isUnmapped(fillPlan)) {
      misses.add(tab, `conditional ${fillPlan.unmapped}`, where);
      return void t.conditional.add(label, "unmapped");
    }
    const newBg = newFillOf(fillPlan);
    // A rule that sets a fill of today's but no text colour (the Refeed tag) takes the row's text colour.
    const newFg = fg === undefined ? (newBg !== bg ? rowText(fillPlan) : undefined) : planText(fg, bg, fillPlan);
    if (isUnmapped(newFg)) {
      misses.add(tab, `conditional ${newFg.unmapped}`, where);
      return void t.conditional.add(label, "unmapped");
    }
    if (newBg === bg && newFg === fg) return void t.conditional.add(label, "unchanged");
    // Only a rule that is rewritten loses its underline, so only that one stops the plan.
    if ((tf as { underline?: unknown }).underline === true) {
      misses.add(tab, "an underlined conditional format (Google cannot rewrite one without dropping the underline)", where);
      return void t.conditional.add(where, "unmapped");
    }
    t.conditional.add(label, `${newBg ?? "no fill"} / ${newFg ?? "no text colour"}`);
    // Only what a conditional format may hold goes back: Google reads back a rule's font and borders (left over from
    // the Excel original, never drawn) but refuses a write that carries them ("ConditionalFormatRule.format only
    // supports bold, italic, strikethrough, foreground color and background color").
    const nextFormat: Record<string, unknown> = conditionalFormatWritable(format);
    if (newBg !== bg) {
      delete nextFormat.backgroundColor;
      nextFormat.backgroundColorStyle = styleOf(newBg!);
    }
    if (newFg !== fg) {
      const nextText: Record<string, unknown> = { ...(nextFormat.textFormat as Record<string, unknown> | undefined), foregroundColorStyle: styleOf(newFg!) };
      delete nextText.foregroundColor;
      nextFormat.textFormat = nextText;
    }
    requests.push({ updateConditionalFormatRule: { index, sheetId, rule: { ...rule, booleanRule: { ...rule.booleanRule, condition: conditionWritable(rule.booleanRule.condition), format: nextFormat } } } });
  });
  return requests;
}

/** The tab colour. */
function tabColourRequests({ tab, sheetId, theme, t, misses }: TabContext, sheet: RestyleSheet): SheetsRequest[] {
  const requests: SheetsRequest[] = [];
  const tabColour = colourOf(theme, sheet.properties.tabColorStyle, sheet.properties.tabColor);
  if (tabColour === RESTYLE_MAP.tabColor.color) t.tabColor.add(tabColour, "unchanged");
  else if (tabColour === undefined || tabColour === RESTYLE_MAP.tabColor.today) {
    t.tabColor.add(tabColour ?? "none", RESTYLE_MAP.tabColor.color);
    requests.push({ updateSheetProperties: { properties: { sheetId, tabColorStyle: styleOf(RESTYLE_MAP.tabColor.color) }, fields: "tabColorStyle" } });
  } else {
    t.tabColor.add(tabColour, "unmapped");
    misses.add(tab, `tab colour ${tabColour}`, "the tab");
  }
  return requests;
}

/** Charts: only the series colour; the full spec as read goes back. */
function chartRequests({ tab, theme, t, misses }: TabContext, sheet: RestyleSheet): SheetsRequest[] {
  const requests: SheetsRequest[] = [];
  for (const chart of sheet.charts ?? []) {
    const where = `chart ${chart.chartId}`;
    if (!chart.spec?.basicChart) {
      misses.add(tab, "a chart that is not a line, bar, column or area chart", where);
      t.charts.add(where, "unmapped");
      continue;
    }
    // The template's bodyweight chart stub may come back with no series at all: nothing to colour.
    const series = chart.spec.basicChart.series ?? [];
    if (series.length === 0) t.charts.add(`${where} (no series)`, "nothing to colour");
    for (const [path, hex] of otherChartColours(chart.spec, theme)) t.charts.add(`${where} ${path} ${hex}`, "listed, left as it is");
    let changed = false;
    const nextSeries = series.map((s, i) => {
      const colour = colourOf(theme, s.colorStyle, s.color);
      if (colour === RESTYLE_MAP.chartSeries) {
        t.charts.add(`${where} series ${i + 1} ${colour}`, "unchanged");
        return s;
      }
      t.charts.add(`${where} series ${i + 1} ${colour ?? "default"}`, RESTYLE_MAP.chartSeries);
      changed = true;
      const next = { ...s, colorStyle: styleOf(RESTYLE_MAP.chartSeries) };
      delete next.color;
      return next;
    });
    if (changed) requests.push({ updateChartSpec: { chartId: chart.chartId, spec: { ...chart.spec, basicChart: { ...chart.spec.basicChart, series: nextSeries } } } });
  }
  return requests;
}

/** A chart's colours other than the series', as [path, hex]; the API can't set some of them (gridlines), so they are only listed. */
function otherChartColours(spec: Record<string, unknown>, theme: Theme): [string, string][] {
  const found: [string, string][] = [];
  const walk = (value: unknown, path: string) => {
    if (typeof value !== "object" || value === null) return;
    if (path.endsWith("basicChart.series")) return;
    for (const [key, v] of Object.entries(value)) {
      if (/color$/i.test(key) && typeof v === "object" && v !== null && !(`${key}Style` in value)) found.push([`${path}.${key}`, colourOf(theme, undefined, v as Rgb)!]);
      else if (/colorStyle$/i.test(key) && typeof v === "object" && v !== null) found.push([`${path}.${key}`, colourOf(theme, v as ColorStyle, undefined) ?? "none"]);
      else walk(v, `${path}.${key}`);
    }
  };
  walk(spec, "spec");
  return found;
}

/** Banded ranges: by the fill table. */
function bandingRequests({ tab, theme, t, misses }: TabContext, sheet: RestyleSheet): SheetsRequest[] {
  const requests: SheetsRequest[] = [];
  for (const band of sheet.bandedRanges ?? []) {
    const where = `banded range ${band.bandedRangeId}`;
    const next: Record<string, BandProps> = {};
    let changed = false;
    let missed = false;
    for (const side of ["rowProperties", "columnProperties"] as const) {
      const props = band[side];
      if (!props) continue;
      const out: BandProps = { ...props };
      for (const key of ["headerColor", "firstBandColor", "secondBandColor", "footerColor"]) {
        const colour = colourOf(theme, props[`${key}Style`] as ColorStyle | undefined, props[key] as Rgb | undefined);
        if (colour === undefined) continue;
        const p = planFill(colour, tab);
        if (isUnmapped(p) || p.kind === "unfilled") {
          misses.add(tab, `banding colour ${colour}`, where);
          t.banding.add(`${key} ${colour}`, "unmapped");
          missed = true;
          continue;
        }
        const to = newFillOf(p)!;
        t.banding.add(`${key} ${colour}`, to === colour ? "unchanged" : to);
        if (to === colour) continue;
        delete out[key];
        out[`${key}Style`] = styleOf(to);
        changed = true;
      }
      next[side] = out;
    }
    if (changed && !missed) requests.push({ updateBanding: { bandedRange: { bandedRangeId: band.bandedRangeId, ...next }, fields: Object.keys(next).join(",") } });
  }
  return requests;
}

/**
 * One client tab's plan. `defaultFamily` is the sheet's default font today: a cell with a value or a fill and no font
 * of its own shows it, so unless it is already Rubik such a cell is mapped as that font (an explicit Rubik).
 */
export function planTab(sheet: RestyleSheet, theme: Theme, defaultFamily: string | undefined, defaultSize: number): TabPlan {
  const tab = sheet.properties.title;
  const sheetId = sheet.properties.sheetId;
  const t = { fills: new Tally(), text: new Tally(), borders: new Tally(), fonts: new Tally(), runs: new Tally(), conditional: new Tally(), charts: new Tally(), banding: new Tally(), tabColor: new Tally() };
  const misses = new Misses();
  const ctx: TabContext = { tab, sheetId, theme, defaultFamily, defaultSize, t, misses };
  const cells = new Map<string, RestyleCell>();
  const targets = new Map<string, PlannedCell>();
  /** The writes of a cell's runs alone, and of its words (with its runs, when it has them), by cell; a cell has at most one. */
  const runWrites = new Map<string, SheetsRequest>();
  const wordWrites = new Map<string, SheetsRequest>();
  const words: string[] = [];
  const otherYellow: string[] = [];
  let absentFontCells = 0;

  forEachCell(sheet.data, (cell, at, row, column) => {
    cells.set(at, cell);
    const planned = planCell(ctx, cell, at, isFoodSlotCell(tab, row, column));
    if (planned?.absentFont) absentFontCells++;
    if (planned?.target && planned.target.changed.size > 0) targets.set(at, { row, column, target: planned.target });
    const write = (data: Record<string, unknown>, fields: string): SheetsRequest => ({ updateCells: { range: gridRange(sheetId, at), rows: [{ values: [data] }], fields } });
    const typed = cell.userEnteredValue?.stringValue;
    if (typed?.includes(RESTYLE_MAP.words.from)) {
      words.push(`${tab}!${at}`);
      const userEnteredValue = { stringValue: typed.split(RESTYLE_MAP.words.from).join(RESTYLE_MAP.words.to) };
      // Same length, so the runs' start indexes still fit; they go back as the plan has them.
      const runs = planned?.runs ?? cell.textFormatRuns;
      wordWrites.set(at, runs ? write({ userEnteredValue, textFormatRuns: runs }, "userEnteredValue,textFormatRuns") : write({ userEnteredValue }, "userEnteredValue"));
      return;
    }
    if (planned?.runs) runWrites.set(at, write({ textFormatRuns: planned.runs }, "textFormatRuns"));
    if (/yellow/i.test(typed ?? "")) otherYellow.push(`${tab}!${at}`);
  });
  const textWrites = new Map([...runWrites, ...wordWrites]);

  const units = [
    ...cellUnits(sheetId, cells, targets, textWrites),
    ...[...conditionalFormatRequests(ctx, sheet), ...tabColourRequests(ctx, sheet), ...chartRequests(ctx, sheet), ...bandingRequests(ctx, sheet)].map((request) => [request]),
  ];
  return {
    report: {
      tab,
      fills: t.fills.list(),
      text: t.text.list(),
      borders: t.borders.list(),
      fonts: t.fonts.list(),
      runs: t.runs.list(),
      conditional: t.conditional.list(),
      charts: t.charts.list(),
      banding: t.banding.list(),
      tabColor: t.tabColor.list(),
      cellsChanged: new Set([...targets.keys(), ...textWrites.keys()]).size,
      absentFontCells,
    },
    units,
    misses,
    words,
    otherYellow,
    cells,
  };
}
