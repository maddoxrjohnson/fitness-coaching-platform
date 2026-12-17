/**
 * Restyling one plan file's nine client tabs to the plan sheets' look: the mapping in
 * `brand/brand-guide.md` "Plan sheet", and the restyle step in "For the project: the plan sheets' look". Same cells,
 * sizes, merges and words; only fills, text colours, borders, fonts, conditional colours, tab colours, a chart's
 * series colour and banding colours change, plus the two "YELLOW cells" lines, protected-range descriptions that say
 * "yellow", the spreadsheet's default font, (once its PNG is live) a logo bar on the Dashboard, and the Logbook's
 * phone layout (narrower columns, taller exercise rows, wrapped names). The coach's tabs
 * (Coaching, Coach - Food Menu, where a template still has them) are never touched.
 *
 * `planRestyle` is pure: it takes one read of the file and returns what it found, what each thing becomes, the
 * requests, and everything outside the mapping. Anything unmapped stops it (no requests), so a file holding a colour
 * or font the guide doesn't cover is never half-restyled. The mapping keys on today's colours, and every new colour
 * except white is outside today's palette, so a second plan of a restyled file has no requests.
 *
 * Messages name tabs, cells (A1), rules and charts, never what a cell holds.
 */
import { MAX_EXERCISES, MAX_MEALS, SLOTS, WEEKDAYS } from "../plan/types";
import { CLIENT_TABS } from "./client-file";
import { a1 } from "./convert-in-place";
import { DAY_TAB, mealFirstRow } from "./day-tab-cells";
import type { GoogleApi } from "./google-api-type";
import { printableError } from "./google-api";
import { type ConditionalFormatRule, END_COLUMN, FIRST_COLUMN, isAppHighlightRule } from "./highlight";
import { rangeKey, type GridRange, type ProtectedRange } from "./protection";
import type { SheetsRequest } from "./sheet-write";
import { BLOCK_ROWS, LOGBOOK_FIRST_BLOCK_ROW, LOGBOOK_TAB } from "./training-cells";

const SHEETS = "https://sheets.googleapis.com/v4/spreadsheets";

/** The PNG the Dashboard's logo bar shows; `=IMAGE()` can show it only once it is live. */
export const LOGO_URL = "https://777training.com/brand/logo-wordmark-on-dark-675.png";
/**
 * Dashboard A1's formula in the logo bar: mode 1, fit to the cell keeping its shape. Mode 4 at a set size (the
 * site header's 44 x 225 px) was resized by Google and looked soft on a laptop scaled to 150%.
 */
export const LOGO_FORMULA = `=IMAGE("${LOGO_URL}", 1)`;
/** The bar's earlier formula: a bar holding it is rewritten to `LOGO_FORMULA` (A1's formula only). */
const OLD_LOGO_FORMULA = `=IMAGE("${LOGO_URL}", 4, 44, 225)`;

type Row = { cells: string; today: string; fill: string; text: string };

/** The guide's "Plan sheet" tables as data. Hex values are plain sheet colours, upper case. */
export const RESTYLE_MAP = {
  /** Colours by kind of cell: today's fill, the new fill and the new text. */
  rows: [
    { cells: "Page (cells filled white)", today: "#FFFFFF", fill: "#FFFFFF", text: "#0C0F0D" },
    { cells: "Tab title bars", today: "#23272E", fill: "#0C0F0D", text: "#F1F3EE" },
    { cells: "Section headers; the High tag", today: "#0F7B83", fill: "#17382A", text: "#F1F3EE" },
    { cells: "Column headers", today: "#DFE7EA", fill: "#DCE6DF", text: "#17382A" },
    { cells: "Row labels", today: "#EDF1F3", fill: "#E6EEE9", text: "#0C0F0D" },
    { cells: "Cells written in", today: "#FFF4CC", fill: "#F1F3EE", text: "#0C0F0D" },
    { cells: "Values the sheet works out", today: "#E5F2F3", fill: "#FFFFFF", text: "#17382A" },
    { cells: "Totals; the Low tag; the tracker's today row", today: "#D7EEE9", fill: "#CFE3D6", text: "#0F3220" },
    { cells: "The Diff row", today: "#FCE4D6", fill: "#FBE3E1", text: "#9E1420" },
    { cells: "Alternate rows", today: "#F2F5F6", fill: "#FFFFFF", text: "#0C0F0D" },
    { cells: "The Refeed tag", today: "#FCE8C4", fill: "#FCEFD2", text: "#5C4300" },
    { cells: "Food Swaps headers", today: "#4BACC6", fill: "#2F5A46", text: "#F1F3EE" },
  ] as readonly Row[],
  /** Text of unfilled cells (which keep no fill). */
  unfilledText: "#0C0F0D",
  /** Today's text colours that take the row's new text colour (white too, on a dark fill). */
  todayText: ["#000000", "#0B4F54", "#1F4E78", "#0F7B83", "#808080"],
  /** Grey slot names and notes: this on white or paper cells, else the cell's text colour. */
  grey: { today: "#808080", text: "#5E7166" },
  /** Teal text on white. */
  teal: { today: "#0F7B83", text: "#17382A" },
  /** The Training Plan's warm swatches: fill and black text stay. */
  warmSwatches: ["#F4B6B6", "#F7EDA6", "#E4F0B4", "#F7C9A8", "#F9DCA0", "#F6C0AE", "#F7CBA8", "#F8D6A3", "#F9E1A1", "#EEF0AC", "#DAF0BD"],
  warmSwatchTab: "Training Plan",
  borders: { hairlineToday: ["#000000", "#BFBFBF", "#999999"], hairline: "#B5C7BC", outlineToday: "#0F7B83", outline: "#17382A" },
  tabColor: { today: "#0F7B83", color: "#17382A" },
  chartSeries: "#17382A",
  fonts: { heading: "Exo 2", body: "Rubik", oswald: "Oswald", bodyToday: ["Lexend", "Calibri"], headingMinSize: 13, shrink: 2, minSize: 7 },
  words: { from: "YELLOW cells", to: "shaded cells" },
  logo: { barFill: "#0C0F0D", title: "COACHING DASHBOARD", titleText: "#F1F3EE", titleSize: 18, rowHeight: 56 },
  /**
   * The Logbook's phone layout in px, checked on a phone: the frozen columns A-F (were
   * 30, 281, 62, 46, 62, 11), every week's six lbs/reps columns (were 50; the week spacers stay), and the seven
   * blocks' nine exercise rows (were 28; two lines of a wrapped exercise name).
   */
  logbook: { columns: [24, 158, 40, 36, 58, 6], logColumn: 40, exerciseRow: 42 },
} as const;

const WHITE = "#FFFFFF";
/**
 * Google's "light green 3", the coach's old hand highlight of changed food rows. Only on a day tab's food rows (C:E of
 * a meal's eight slot rows) is it known: there it takes the "Cells written in" row. Anywhere else it is unmapped.
 */
const OLD_HAND_HIGHLIGHT = "#D9EAD3";
const WRITTEN_IN = RESTYLE_MAP.rows.find((r) => r.cells === "Cells written in")!;
const DAY_TABS = new Set<string>(Object.values(DAY_TAB));
/** The food slot rows of a day tab, zero-based. */
const FOOD_ROWS = new Set(Array.from({ length: MAX_MEALS }, (_, m) => SLOTS.map((_, i) => mealFirstRow(m + 1) + i - 1)).flat());
/** Whether a cell (zero-based) is in C:E of a day tab's food slot rows, where the old hand highlight was used. */
const isFoodSlotCell = (tab: string, row: number, column: number) => DAY_TABS.has(tab) && FOOD_ROWS.has(row) && column >= FIRST_COLUMN && column < END_COLUMN;
/** Every new text colour: left as it is when found. */
const NEW_TEXT = new Set(RESTYLE_MAP.rows.map((r) => r.text).concat(RESTYLE_MAP.grey.text, RESTYLE_MAP.teal.text, RESTYLE_MAP.unfilledText));
/** Row by today's fill, and (for a restyled file) by its new fill; white is both and stays the page row. */
const ROW_BY_TODAY = new Map(RESTYLE_MAP.rows.map((r) => [r.today, r]));
const ROW_BY_NEW = new Map(RESTYLE_MAP.rows.filter((r) => !ROW_BY_TODAY.has(r.fill)).map((r) => [r.fill, r]));
/** Fills whose text is light: white text on them is "white on a dark fill". */
const DARK = (fill: string | undefined) => fill !== undefined && (ROW_BY_TODAY.get(fill) ?? ROW_BY_NEW.get(fill))?.text === "#F1F3EE";
/** Every colour the mapping names, which a read colour within rounding of is taken as. */
const KNOWN = [...new Set([
  ...RESTYLE_MAP.rows.flatMap((r) => [r.today, r.fill, r.text]),
  ...RESTYLE_MAP.todayText, RESTYLE_MAP.grey.text, RESTYLE_MAP.teal.text, ...RESTYLE_MAP.warmSwatches,
  ...RESTYLE_MAP.borders.hairlineToday, RESTYLE_MAP.borders.hairline, RESTYLE_MAP.borders.outline, WHITE, OLD_HAND_HIGHLIGHT,
])];

// --- The read -------------------------------------------------------------------------------------------------------

type Rgb = { red?: number; green?: number; blue?: number; alpha?: number };
type ColorStyle = { rgbColor?: Rgb; themeColor?: string };
type Border = { style?: string; width?: number; color?: Rgb; colorStyle?: ColorStyle };
type Side = "top" | "bottom" | "left" | "right";
type Borders = Partial<Record<Side, Border>>;
/** A text format as read: a cell's, a run's (only what differs from its cell) or a conditional rule's. */
export type RestyleTextFormat = {
  foregroundColor?: Rgb;
  foregroundColorStyle?: ColorStyle;
  fontFamily?: string;
  fontSize?: number;
  bold?: boolean;
  italic?: boolean;
  link?: { uri?: string };
} & Record<string, unknown>;
type CellFormat = { backgroundColor?: Rgb; backgroundColorStyle?: ColorStyle; textFormat?: RestyleTextFormat; borders?: Borders; wrapStrategy?: string } & Record<string, unknown>;
type TextRun = { startIndex?: number; format?: RestyleTextFormat };
/** One cell as `RESTYLE_FIELDS` reads it. */
export type RestyleCell = {
  userEnteredValue?: { stringValue?: string; formulaValue?: string; numberValue?: number; boolValue?: boolean } & Record<string, unknown>;
  userEnteredFormat?: CellFormat;
  textFormatRuns?: TextRun[];
};
type ConditionalRule = { ranges?: GridRange[]; booleanRule?: { condition?: unknown; format?: { backgroundColor?: Rgb; backgroundColorStyle?: ColorStyle; textFormat?: RestyleTextFormat } & Record<string, unknown> }; gradientRule?: unknown };
type Chart = { chartId?: number; spec?: Record<string, unknown> & { basicChart?: { series?: ({ color?: Rgb; colorStyle?: ColorStyle } & Record<string, unknown>)[] } & Record<string, unknown> } };
type BandProps = Record<string, unknown>;
type BandedRange = { bandedRangeId?: number; range?: GridRange; rowProperties?: BandProps; columnProperties?: BandProps };
/** One tab as `RESTYLE_FIELDS` reads it. */
export type RestyleSheet = {
  properties: { sheetId: number; title: string; tabColor?: Rgb; tabColorStyle?: ColorStyle; gridProperties?: { frozenColumnCount?: number } & Record<string, unknown> };
  conditionalFormats?: ConditionalRule[];
  charts?: Chart[];
  bandedRanges?: BandedRange[];
  protectedRanges?: ProtectedRange[];
  merges?: GridRange[];
  data?: { startRow?: number; startColumn?: number; rowMetadata?: { pixelSize?: number }[]; columnMetadata?: { pixelSize?: number }[]; rowData?: { values?: RestyleCell[] }[] }[];
};
/** A file as `RESTYLE_FIELDS` reads it. */
export type RestyleRead = {
  properties?: {
    defaultFormat?: { textFormat?: RestyleTextFormat };
    spreadsheetTheme?: { themeColors?: { colorType?: string; color?: ColorStyle }[] };
    /** Google's per-file "Allow access" for IMAGE and the IMPORT functions; absent means off. */
    importFunctionsExternalUrlAccessAllowed?: boolean;
  };
  sheets?: RestyleSheet[];
};

/** The one `spreadsheets.get` fields mask the plan needs (every tab; only the nine client tabs are planned). */
export const RESTYLE_FIELDS =
  "properties(defaultFormat,spreadsheetTheme,importFunctionsExternalUrlAccessAllowed)," +
  "sheets(properties(sheetId,title,tabColor,tabColorStyle,gridProperties),conditionalFormats,charts,bandedRanges," +
  "protectedRanges(protectedRangeId,range,namedRangeId,description,warningOnly,editors,unprotectedRanges),merges," +
  "data(startRow,startColumn,rowMetadata(pixelSize),columnMetadata(pixelSize),rowData(values(userEnteredValue,userEnteredFormat(backgroundColor,backgroundColorStyle,textFormat,borders,wrapStrategy),textFormatRuns))))";

// --- The plan's shape -----------------------------------------------------------------------------------------------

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
export type RestyleReport = {
  tabs: RestyleTabReport[];
  /** The sheet's default font today and what `restyleSheet` sets it to ("unchanged" when already Rubik). */
  defaultFont: RestyleChange;
  /** Cells on the nine tabs with a value or a fill and no font of their own. */
  absentFontCells: number;
  /** One line: what happens to those cells if Google takes the default-font write, and if it doesn't. */
  defaultFontNote: string;
  /** Protected ranges whose description says "yellow", by tab ("Daily Tracker rule 3"). */
  protectedRanges: string[];
  /** The "YELLOW cells" lines found, as "Tab!A1". */
  words: string[];
  /** Other mentions of "yellow" on the client tabs, left as they are (food names and the like). */
  otherYellow: string[];
  /**
   * The file's "Allow access" for pictures from outside Google, which the logo's `=IMAGE()` needs (without it the
   * logo shows #REF and every editor is asked to allow it): "switched on" with the logo bar, "already on", or "not
   * needed" (no logo bar). It can't be switched off again from the sheet, so only a file with the logo bar gets it.
   */
  externalImages: "switched on" | "already on" | "not needed";
  /** The logo bar holds the old sized picture formula, which the plan rewrites to fit the cell (`LOGO_FORMULA`). */
  logoUpdated: boolean;
  /**
   * The Logbook's phone layout (`RESTYLE_MAP.logbook`): "changed" when the plan sets some width, height or wrap,
   * "already" when all are as approved, "not planned" when the tab isn't the template's shape (an unmapped line says why).
   */
  logbookLayout: "changed" | "already" | "not planned";
};
/**
 * `requests` in order; `batches` the same requests cut into `spreadsheets.batchUpdate` calls of at most `BATCH_CELLS`
 * cells, never splitting a group that must land together (a chunk of cells with its runs and words; the logo bar).
 */
export type RestylePlan = { report: RestyleReport; unmapped: string[]; requests: SheetsRequest[]; batches: SheetsRequest[][]; logo: "built" | "skipped" | "present" };

// --- Colours --------------------------------------------------------------------------------------------------------

const channel = (v: number | undefined) => Math.round(Math.min(1, Math.max(0, v ?? 0)) * 255);
const hexOfRgb = (c: Rgb) => `#${[c.red, c.green, c.blue].map((v) => channel(v).toString(16).padStart(2, "0")).join("").toUpperCase()}`;
const parts = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
/** A read colour as the mapping's own hex when within one step a channel of it (the API's floats round either way). */
function canon(hex: string): string {
  if (KNOWN.includes(hex)) return hex;
  const p = parts(hex);
  return KNOWN.find((k) => parts(k).every((v, i) => Math.abs(v - p[i]) <= 1)) ?? hex;
}
/** An upper-case hex as a Sheets colour. */
export const rgbOf = (hex: string): Rgb => {
  const [r, g, b] = parts(hex);
  // Four places is exact to the 8-bit channel and keeps a request of tens of thousands of cells small.
  const unit = (v: number) => Math.round((v / 255) * 10000) / 10000;
  return { red: unit(r), green: unit(g), blue: unit(b) };
};
const styleOf = (hex: string): ColorStyle => ({ rgbColor: rgbOf(hex) });

type Theme = Map<string, string>;
const themeOf = (read: RestyleRead): Theme =>
  new Map((read.properties?.spreadsheetTheme?.themeColors ?? []).flatMap((t) => (t.colorType && t.color?.rgbColor ? [[t.colorType, hexOfRgb(t.color.rgbColor)]] : [])));

/**
 * A colour as hex, the Style field winning over the old one; a theme colour through the file's theme ("theme X" when
 * the theme lacks it, which nothing maps). Undefined when neither is set.
 */
function colourOf(theme: Theme, style: ColorStyle | undefined, old: Rgb | undefined): string | undefined {
  if (style?.rgbColor) return canon(hexOfRgb(style.rgbColor));
  if (style?.themeColor) {
    const hex = theme.get(style.themeColor);
    return hex === undefined ? `theme ${style.themeColor}` : canon(hex);
  }
  return old ? canon(hexOfRgb(old)) : undefined;
}

// --- The rules ------------------------------------------------------------------------------------------------------

type Unmapped = { unmapped: string };
const isUnmapped = (x: unknown): x is Unmapped => typeof x === "object" && x !== null && "unmapped" in x;

/** What a fill becomes and the row its text follows ("unfilled" keeps no fill; "swatch" keeps fill and black text). */
type FillPlan = { kind: "unfilled" } | { kind: "swatch"; fill: string } | { kind: "row"; fill: string; row: Row };
/** `foodSlot`: the cell is in C:E of a day tab's food slot rows, where the old hand highlight is known. */
function planFill(fill: string | undefined, tab: string, foodSlot = false): FillPlan | Unmapped {
  if (fill === undefined) return { kind: "unfilled" };
  if (fill === OLD_HAND_HIGHLIGHT && foodSlot) return { kind: "row", fill: WRITTEN_IN.fill, row: WRITTEN_IN };
  const row = ROW_BY_TODAY.get(fill) ?? ROW_BY_NEW.get(fill);
  if (row) return { kind: "row", fill: ROW_BY_TODAY.has(fill) ? row.fill : fill, row };
  if (tab === RESTYLE_MAP.warmSwatchTab && (RESTYLE_MAP.warmSwatches as readonly string[]).includes(fill)) return { kind: "swatch", fill };
  return { unmapped: `fill ${fill}` };
}
const newFillOf = (p: FillPlan) => (p.kind === "unfilled" ? undefined : p.fill);
const rowText = (p: FillPlan) => (p.kind === "row" ? p.row.text : RESTYLE_MAP.unfilledText);

/**
 * A text colour's new value on a cell whose fill today is `fill` and becomes `plan`, by the guide's text rules.
 * Unfilled counts as white for matching and for the grey and teal rules.
 */
function planText(text: string, fill: string | undefined, plan: FillPlan): string | Unmapped {
  const effective = fill ?? WHITE;
  const after = newFillOf(plan);
  if (text === effective) return after ?? WHITE; // hidden helpers and white on white keep matching their fill
  if (plan.kind === "swatch") return text === "#000000" ? text : { unmapped: `text ${text} on warm swatch ${fill}` };
  if (NEW_TEXT.has(text)) return text;
  if (text === RESTYLE_MAP.grey.today) return after === undefined || after === WHITE || after === "#F1F3EE" ? RESTYLE_MAP.grey.text : rowText(plan);
  if (text === RESTYLE_MAP.teal.today && effective === WHITE) return RESTYLE_MAP.teal.text;
  if ((RESTYLE_MAP.todayText as readonly string[]).includes(text)) return rowText(plan);
  if (text === WHITE && DARK(fill)) return rowText(plan);
  return { unmapped: `text ${text} on ${fill ?? "no fill"}` };
}

type Font = { fontFamily?: string; fontSize?: number; bold?: boolean; italic?: boolean };
const FONT_KEYS = ["fontFamily", "fontSize", "bold", "italic"] as const;
/**
 * A font's new form (family set; size, bold and italic as they end up), or null when it stays. An absent family
 * stays absent here: the caller passes the sheet's default family in its place where it counts (see `planTab`).
 * `defaultSize` stands in for an absent size in the Oswald rules.
 */
function planFont(font: Font, defaultSize: number): Font | null | Unmapped {
  const family = font.fontFamily;
  if (family === undefined) return null;
  const f = RESTYLE_MAP.fonts;
  const lower = family.toLowerCase();
  if (lower === f.heading.toLowerCase() || lower === f.body.toLowerCase()) return null;
  if (lower === f.oswald.toLowerCase()) {
    const size = font.fontSize ?? defaultSize;
    if (font.bold === true && size >= f.headingMinSize) return { ...font, fontFamily: f.heading, bold: true, italic: true };
    return { ...font, fontFamily: f.body, bold: true, fontSize: Math.max(f.minSize, size - f.shrink) };
  }
  if (f.bodyToday.some((b) => b.toLowerCase() === lower)) return { ...font, fontFamily: f.body };
  return { unmapped: `font ${family}` };
}
/** Whether two values of a font part look the same: an absent bold or italic is off. */
const sameFontPart = (key: keyof Font, a: unknown, b: unknown) => (key === "bold" || key === "italic" ? (a ?? false) === (b ?? false) : a === b);
/** A run's own format as one label ("Lexend 9 bold #0F7B83", "link underline #1155CC"); "plain" when it has none. */
function runFormatName(format: RestyleTextFormat): string {
  const colour = format.foregroundColorStyle?.rgbColor ?? format.foregroundColor;
  const parts = [
    format.link !== undefined ? "link" : "",
    format.fontFamily ?? "",
    format.fontSize ?? "",
    format.bold === undefined ? "" : format.bold ? "bold" : "not bold",
    format.italic === undefined ? "" : format.italic ? "italic" : "not italic",
    format.underline === undefined ? "" : format.underline ? "underline" : "no underline",
    format.strikethrough === undefined ? "" : format.strikethrough ? "strikethrough" : "no strikethrough",
    colour ? hexOfRgb(colour) : format.foregroundColorStyle?.themeColor ? `theme ${format.foregroundColorStyle.themeColor}` : "",
  ].filter((x) => x !== "");
  return parts.length > 0 ? parts.join(" ") : "plain";
}
const fontName = (f: Font) => [f.fontFamily ?? "(default)", f.fontSize ?? "", f.bold ? "bold" : "", f.italic ? "italic" : ""].filter((x) => x !== "").join(" ");

type BorderPlan = { border: Border; from: string; to: string } | Unmapped;
function planBorder(theme: Theme, b: Border): BorderPlan {
  const style = b.style ?? "NONE";
  const colour = colourOf(theme, b.colorStyle, b.color) ?? "#000000"; // the API returns black as {} or no colour
  const from = `${style} ${colour}`;
  const keep = { border: b, from, to: "unchanged" };
  if (style === "NONE" || colour === WHITE) return keep;
  const m = RESTYLE_MAP.borders;
  const to = (hex: string): BorderPlan => {
    const border: Border = { ...b, colorStyle: styleOf(hex) };
    delete border.color;
    return { border, from, to: `${style} ${hex}` };
  };
  if (style === "SOLID") return (m.hairlineToday as readonly string[]).includes(colour) ? to(m.hairline) : colour === m.hairline ? keep : { unmapped: `border ${from}` };
  if (style === "SOLID_MEDIUM" || style === "SOLID_THICK") return colour === m.outlineToday ? to(m.outline) : colour === m.outline ? keep : { unmapped: `border ${from}` };
  return { unmapped: `border ${from}` };
}

// --- Planning -------------------------------------------------------------------------------------------------------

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

/** At most this many rows, and cells, per `updateCells`; requests go out in batches of at most `BATCH_CELLS` cells. */
const CHUNK_ROWS = 200;
const CHUNK_CELLS = 2500;
const BATCH_CELLS = 5000;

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
export function conditionalFormatWritable(format: Record<string, unknown> & { textFormat?: Record<string, unknown> }): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of CONDITIONAL_FORMAT_KEYS) if (format[k] !== undefined) out[k] = format[k];
  const text: Record<string, unknown> = {};
  for (const k of CONDITIONAL_TEXT_KEYS) if (format.textFormat?.[k] !== undefined) text[k] = format.textFormat[k];
  if (Object.keys(text).length > 0) out.textFormat = text;
  return out;
}

/**
 * One client tab's plan. `defaultFamily` is the sheet's default font today: a cell with a value or a fill and no font
 * of its own shows it, so unless it is already Rubik such a cell is mapped as that font (an explicit Rubik).
 */
function planTab(sheet: RestyleSheet, theme: Theme, defaultFamily: string | undefined, defaultSize: number): TabPlan {
  const tab = sheet.properties.title;
  const sheetId = sheet.properties.sheetId;
  const t = { fills: new Tally(), text: new Tally(), borders: new Tally(), fonts: new Tally(), runs: new Tally(), conditional: new Tally(), charts: new Tally(), banding: new Tally(), tabColor: new Tally() };
  const misses = new Misses();
  const units: SheetsRequest[][] = [];
  const emit = (request: SheetsRequest) => void units.push([request]);
  const targets = new Map<string, { row: number; column: number; target: CellTarget }>();
  /** The word writes (value, and runs when the cell has them), by cell. */
  const wordWrites = new Map<string, SheetsRequest>();
  const words: string[] = [];
  const otherYellow: string[] = [];
  const cells = new Map<string, RestyleCell>();
  /** Cells whose runs the plan changes, with their runs after. */
  const runsAfter = new Map<string, TextRun[]>();
  let absentFontCells = 0;

  for (const block of sheet.data ?? []) {
    (block.rowData ?? []).forEach((rowData, i) => {
      (rowData.values ?? []).forEach((cell, j) => {
        const row = (block.startRow ?? 0) + i;
        const column = (block.startColumn ?? 0) + j;
        const at = a1(column, row);
        cells.set(at, cell);
        const target = planCell(cell, at, isFoodSlotCell(tab, row, column));
        if (target && target.changed.size > 0) targets.set(at, { row, column, target });
        const typed = cell.userEnteredValue?.stringValue;
        if (typed?.includes(RESTYLE_MAP.words.from)) {
          words.push(`${tab}!${at}`);
          const userEnteredValue = { stringValue: typed.split(RESTYLE_MAP.words.from).join(RESTYLE_MAP.words.to) };
          // Same length, so the runs' start indexes still fit; they go back as the plan has them.
          const runs = runsAfter.get(at) ?? cell.textFormatRuns;
          const fields = runs ? "userEnteredValue,textFormatRuns" : "userEnteredValue";
          wordWrites.set(at, { updateCells: { range: oneCell(sheetId, row, column), rows: [{ values: [runs ? { userEnteredValue, textFormatRuns: runs } : { userEnteredValue }] }], fields } });
          runsAfter.delete(at);
        } else if (/yellow/i.test(typed ?? "")) otherYellow.push(`${tab}!${at}`);
      });
    });
  }

  function planCell(cell: RestyleCell, at: string, foodSlot: boolean): CellTarget | null {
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
      misses.add(tab, what, at);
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
    if (shown) absentFontCells++;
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
    if (cell.textFormatRuns) {
      const cellFontAfter: Font = nextFont && !isUnmapped(nextFont) ? nextFont : effective;
      const runs = planRuns(cell.textFormatRuns, fill, fillPlan, effective, cellFontAfter, (what) => miss(what));
      if (runs) runsAfter.set(at, runs);
    }
    return missed ? null : { values, changed };
  }

  /**
   * A cell's runs after the restyle, or null when none changes. `cellFont` is the cell's font today (its default
   * family filled in), `cellFontAfter` the cell's font after. A run with its own colour gets the text rules; a run
   * with its own family, or with its own size, bold or italic on an Oswald cell (whose size and weight the mapping
   * changes), gets the font rules through the keys it already has. Every distinct run format is tallied.
   */
  function planRuns(runs: TextRun[], fill: string | undefined, fillPlan: FillPlan, cellFont: Font, cellFontAfter: Font, miss: (what: string) => void): TextRun[] | null {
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

  // Cell format writes, in row chunks over the changed cells' columns.
  const changedCells = [...targets.values()].sort((a, b) => a.row - b.row || a.column - b.column);
  const chunks: (typeof changedCells)[] = [];
  for (const c of changedCells) {
    const last = chunks.at(-1);
    if (last && Math.floor(c.row / CHUNK_ROWS) === Math.floor(last[0].row / CHUNK_ROWS)) last.push(c);
    else chunks.push([c]);
  }
  type Chunk = typeof changedCells;
  const split = (chunk: Chunk): Chunk[] => {
    const rows = chunk.at(-1)!.row - chunk[0].row + 1;
    const columns = Math.max(...chunk.map((c) => c.column)) - Math.min(...chunk.map((c) => c.column)) + 1;
    if (rows <= 1 || rows * columns <= CHUNK_CELLS) return [chunk];
    const middle = chunk[0].row + Math.floor(rows / 2);
    return [...split(chunk.filter((c) => c.row < middle)), ...split(chunk.filter((c) => c.row >= middle))];
  };
  const fitted = chunks.flatMap(split);
  for (const chunk of fitted) {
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
    for (const c of chunk) unit.push(...runAndWordWrites(a1(c.column, c.row)));
    units.push(unit);
  }
  // Word cells count too: their runs left runsAfter when the word write took them.
  const runCells = new Set([...runsAfter.keys(), ...wordWrites.keys()]);
  for (const at of [...new Set([...runsAfter.keys(), ...wordWrites.keys()])]) {
    const rest = runAndWordWrites(at);
    if (rest.length > 0) units.push(rest);
  }

  /** The run and word writes still owed for a cell (each is handed out once). */
  function runAndWordWrites(at: string): SheetsRequest[] {
    const out: SheetsRequest[] = [];
    const runs = runsAfter.get(at);
    if (runs) {
      const { column, row } = indexOf(at);
      out.push({ updateCells: { range: oneCell(sheetId, row, column), rows: [{ values: [{ textFormatRuns: runs }] }], fields: "textFormatRuns" } });
      runsAfter.delete(at);
    }
    const word = wordWrites.get(at);
    if (word) {
      out.push(word);
      wordWrites.delete(at);
    }
    return out;
  }

  // Conditional format rules: only their colours.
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
    emit({ updateConditionalFormatRule: { index, sheetId, rule: { ...rule, booleanRule: { ...rule.booleanRule, condition: conditionWritable(rule.booleanRule.condition), format: nextFormat } } } });
  });

  // Tab colour.
  const tabColour = colourOf(theme, sheet.properties.tabColorStyle, sheet.properties.tabColor);
  if (tabColour === RESTYLE_MAP.tabColor.color) t.tabColor.add(tabColour, "unchanged");
  else if (tabColour === undefined || tabColour === RESTYLE_MAP.tabColor.today) {
    t.tabColor.add(tabColour ?? "none", RESTYLE_MAP.tabColor.color);
    emit({ updateSheetProperties: { properties: { sheetId, tabColorStyle: styleOf(RESTYLE_MAP.tabColor.color) }, fields: "tabColorStyle" } });
  } else {
    t.tabColor.add(tabColour, "unmapped");
    misses.add(tab, `tab colour ${tabColour}`, "the tab");
  }

  // Charts: only the series colour; the full spec as read goes back.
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
    if (changed) emit({ updateChartSpec: { chartId: chart.chartId, spec: { ...chart.spec, basicChart: { ...chart.spec.basicChart, series: nextSeries } } } });
  }

  // Banded ranges: by the fill table.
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
    if (changed && !missed) emit({ updateBanding: { bandedRange: { bandedRangeId: band.bandedRangeId, ...next }, fields: Object.keys(next).join(",") } });
  }

  const cellsChanged = new Set([...targets.keys(), ...runCells]).size;
  return {
    report: { tab, fills: t.fills.list(), text: t.text.list(), borders: t.borders.list(), fonts: t.fonts.list(), runs: t.runs.list(), conditional: t.conditional.list(), charts: t.charts.list(), banding: t.banding.list(), tabColor: t.tabColor.list(), cellsChanged, absentFontCells },
    units,
    misses,
    words,
    otherYellow,
    cells,
  };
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

const oneCell = (sheetId: number, row: number, column: number) => ({ sheetId, startRowIndex: row, endRowIndex: row + 1, startColumnIndex: column, endColumnIndex: column + 1 });
function indexOf(at: string): { column: number; row: number } {
  const m = /^([A-Z]+)(\d+)$/.exec(at)!;
  return { column: [...m[1]].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1, row: Number(m[2]) - 1 };
}

/** "yellow" as "shaded", in the same case ("Yellow" as "Shaded", "YELLOW" as "SHADED"). */
const shaded = (text: string) =>
  text.replace(/yellow/gi, (w) => (w === w.toUpperCase() ? "SHADED" : w[0] === w[0].toUpperCase() ? "Shaded" : "shaded"));

/** Whether a formula is `expected` (spaces and case aside). */
const sameFormula = (formula: string | undefined, expected: string) => formula !== undefined && formula.replace(/\s+/g, "").toLowerCase() === expected.replace(/\s+/g, "").toLowerCase();
/** Whether a formula is the logo bar's, today's or the old one. */
const isLogoFormula = (formula: string | undefined) => sameFormula(formula, LOGO_FORMULA) || sameFormula(formula, OLD_LOGO_FORMULA);

const sameRange = (m: GridRange, c1: number, c2: number) => (m.startRowIndex ?? 0) === 0 && m.endRowIndex === 1 && (m.startColumnIndex ?? 0) === c1 && m.endColumnIndex === c2;

/**
 * Whether the Dashboard's logo bar is there: A1 holds its formula and D1 its title (both, so a run that stopped
 * between them builds it again). "outdated" when A1 holds the old formula (`OLD_LOGO_FORMULA`).
 */
function logoPresent(cells: Map<string, RestyleCell>): "present" | "outdated" | false {
  const formula = cells.get("A1")?.userEnteredValue?.formulaValue;
  if (!isLogoFormula(formula) || cells.get("D1")?.userEnteredValue?.stringValue !== RESTYLE_MAP.logo.title) return false;
  return sameFormula(formula, LOGO_FORMULA) ? "present" : "outdated";
}

/** Rewrites only Dashboard A1's formula to `LOGO_FORMULA`, for a bar holding the old one; its format stays. */
const logoUpdateRequest = (sheetId: number): SheetsRequest => ({
  updateCells: { range: oneCell(sheetId, 0, 0), rows: [{ values: [{ userEnteredValue: { formulaValue: LOGO_FORMULA } }] }], fields: "userEnteredValue" },
});

/**
 * The logo bar's requests, in the order they must land (merges, D1's title, then A1's image, so A1 holding the formula
 * means the rest is done), or why it can't be built. Row 1's merges must be the template's A1:J1, or A1:C1 and D1:J1
 * (a bar part-built); B1:C1 and E1:J1 must be empty, A1 empty, the title or the formula, and D1 empty or the title, as
 * merging keeps only each range's first value.
 */
function logoRequests(sheet: RestyleSheet, cells: Map<string, RestyleCell>): SheetsRequest[] | Unmapped {
  const sheetId = sheet.properties.sheetId;
  const l = RESTYLE_MAP.logo;
  const inRow1 = (sheet.merges ?? []).filter((m) => (m.startRowIndex ?? 0) === 0 && (m.startColumnIndex ?? 0) < 10);
  const before = inRow1.length === 1 && sameRange(inRow1[0], 0, 10);
  const after = inRow1.length === 2 && inRow1.some((m) => sameRange(m, 0, 3)) && inRow1.some((m) => sameRange(m, 3, 10));
  if (!before && !after) return { unmapped: "row 1 merges other than A1:J1 (or A1:C1 and D1:J1), so the logo bar can't be built" };
  const value = (at: string) => cells.get(at)?.userEnteredValue;
  const held = ["B1", "C1", "E1", "F1", "G1", "H1", "I1", "J1"].filter((at) => value(at) !== undefined);
  const a1Value = value("A1");
  if (a1Value !== undefined && a1Value.stringValue !== l.title && !isLogoFormula(a1Value.formulaValue)) held.unshift("A1");
  const d1Value = value("D1");
  if (d1Value !== undefined && d1Value.stringValue !== l.title) held.push("D1");
  if (held.length > 0) return { unmapped: `row 1 holds values the logo bar would cover (${held.join(", ")})` };
  const range = (c1: number, c2: number) => ({ sheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: c1, endColumnIndex: c2 });
  return [
    ...(before
      ? [{ unmergeCells: { range: range(0, 10) } }, { mergeCells: { range: range(0, 3), mergeType: "MERGE_ALL" } }, { mergeCells: { range: range(3, 10), mergeType: "MERGE_ALL" } }]
      : []),
    { updateDimensionProperties: { range: { sheetId, dimension: "ROWS", startIndex: 0, endIndex: 1 }, properties: { pixelSize: l.rowHeight }, fields: "pixelSize" } },
    {
      updateCells: {
        range: range(3, 4),
        rows: [{ values: [{
          userEnteredValue: { stringValue: l.title },
          userEnteredFormat: {
            backgroundColorStyle: styleOf(l.barFill),
            horizontalAlignment: "RIGHT",
            verticalAlignment: "MIDDLE",
            textFormat: { foregroundColorStyle: styleOf(l.titleText), fontFamily: RESTYLE_MAP.fonts.heading, fontSize: l.titleSize, bold: true, italic: true },
          },
        }] }],
        fields: [
          "userEnteredValue", "userEnteredFormat.backgroundColorStyle", "userEnteredFormat.horizontalAlignment", "userEnteredFormat.verticalAlignment",
          "userEnteredFormat.textFormat.foregroundColorStyle", "userEnteredFormat.textFormat.fontFamily", "userEnteredFormat.textFormat.fontSize",
          "userEnteredFormat.textFormat.bold", "userEnteredFormat.textFormat.italic",
        ].join(","),
      },
    },
    {
      updateCells: {
        range: range(0, 1),
        rows: [{ values: [{ userEnteredValue: { formulaValue: LOGO_FORMULA }, userEnteredFormat: { backgroundColorStyle: styleOf(l.barFill), horizontalAlignment: "LEFT", verticalAlignment: "MIDDLE" } }] }],
        fields: "userEnteredValue,userEnteredFormat.backgroundColorStyle,userEnteredFormat.horizontalAlignment,userEnteredFormat.verticalAlignment",
      },
    },
  ];
}

/** The one cell field besides `CELL_FORMAT_FIELDS` the plan sets: the Logbook's exercise names wrap. */
export const WRAP_FIELD = "userEnteredFormat.wrapStrategy";

/** Logbook row 5's headers in A5:E5 (case and outer spaces aside); "WEEK 1" and "WEEK 52" head the first and last weeks' columns (G4, MZ4). */
const LOGBOOK_HEADERS = ["#", "exercise", "wu sets", "sets", "reps"];
const LOGBOOK_FROZEN_COLUMNS = 6;
const LOGBOOK_WEEKS = 52;
/** Each week's columns from G: six lbs/reps columns, then a spacer left as it is. */
const LOGBOOK_WEEK_COLUMNS = 7;

/**
 * The Logbook's phone layout (`RESTYLE_MAP.logbook`), or why the tab isn't the shape it is for. Only sizes that
 * differ are set (contiguous runs with the same size in one request), with `pixelSize` alone in the mask, so hidden
 * rows stay hidden; only exercise-name cells not already wrapping get `WRAP_FIELD`. Nothing when all is as approved.
 */
function logbookLayoutRequests(sheet: RestyleSheet, cells: Map<string, RestyleCell>): SheetsRequest[] | Unmapped {
  const sheetId = sheet.properties.sheetId;
  const value = (at: string) => cells.get(at)?.userEnteredValue;
  const wrong: string[] = [];
  const frozen = sheet.properties.gridProperties?.frozenColumnCount ?? 0;
  if (frozen !== LOGBOOK_FROZEN_COLUMNS) wrong.push(`${frozen} frozen columns, not ${LOGBOOK_FROZEN_COLUMNS}`);
  const headerRow = LOGBOOK_FIRST_BLOCK_ROW + 1;
  if (LOGBOOK_HEADERS.some((h, c) => value(a1(c, headerRow - 1))?.stringValue?.trim().toLowerCase() !== h)) wrong.push(`A${headerRow}:E${headerRow} are not the exercise headings`);
  // The first and last weeks' headings (typed or a formula), so a shifted tab stops before its columns are resized.
  const weekHeading = (n: number) => {
    const at = a1(LOGBOOK_FROZEN_COLUMNS + (n - 1) * LOGBOOK_WEEK_COLUMNS, LOGBOOK_FIRST_BLOCK_ROW - 1);
    const week = value(at);
    if (!new RegExp(`WEEK\\s*${n}(?!\\d)`, "i").test(week?.stringValue ?? week?.formulaValue ?? "")) wrong.push(`${at} is not the WEEK ${n} heading`);
  };
  weekHeading(1);
  weekHeading(LOGBOOK_WEEKS);
  if (wrong.length > 0) return { unmapped: `not laid out as the template (${wrong.join("; ")}), so it can't be narrowed for phones` };

  const sizes = (key: "rowMetadata" | "columnMetadata") => {
    const out = new Map<number, number | undefined>();
    for (const block of sheet.data ?? []) (block[key] ?? []).forEach((m, i) => out.set((key === "rowMetadata" ? (block.startRow ?? 0) : (block.startColumn ?? 0)) + i, m.pixelSize));
    return out;
  };
  const columnSizes = sizes("columnMetadata");
  const rowSizes = sizes("rowMetadata");
  const l = RESTYLE_MAP.logbook;

  const columns: [number, number][] = l.columns.map((px, c) => [c, px]);
  const firstWeek = LOGBOOK_FROZEN_COLUMNS;
  for (let c = firstWeek; c < firstWeek + LOGBOOK_WEEKS * LOGBOOK_WEEK_COLUMNS; c++) if ((c - firstWeek) % LOGBOOK_WEEK_COLUMNS < LOGBOOK_WEEK_COLUMNS - 1) columns.push([c, l.logColumn]);
  // Each block: banner, two heading rows, then the exercise rows (0-based here).
  const exerciseRows = WEEKDAYS.flatMap((_, k) => Array.from({ length: MAX_EXERCISES }, (_, i) => LOGBOOK_FIRST_BLOCK_ROW - 1 + BLOCK_ROWS * k + 3 + i)).filter((r) => rowSizes.has(r));

  /** Contiguous indexes (in order) that need the same thing, as [first, end) runs. */
  const runs = <T>(wanted: [number, T][], needs: (index: number, want: T) => boolean) => {
    const out: { start: number; end: number; want: T }[] = [];
    for (const [index, want] of wanted) {
      if (!needs(index, want)) continue;
      const last = out.at(-1);
      if (last && last.end === index && last.want === want) last.end++;
      else out.push({ start: index, end: index + 1, want });
    }
    return out;
  };
  const resize = (dimension: "COLUMNS" | "ROWS", current: Map<number, number | undefined>, wanted: [number, number][]): SheetsRequest[] =>
    runs(wanted, (i, px) => current.has(i) && current.get(i) !== px).map(({ start, end, want }) => ({
      updateDimensionProperties: { range: { sheetId, dimension, startIndex: start, endIndex: end }, properties: { pixelSize: want }, fields: "pixelSize" },
    }));
  const wraps = runs(exerciseRows.map((r): [number, true] => [r, true]), (r) => cells.get(a1(1, r))?.userEnteredFormat?.wrapStrategy !== "WRAP").map(({ start, end }) => ({
    repeatCell: { range: { sheetId, startRowIndex: start, endRowIndex: end, startColumnIndex: 1, endColumnIndex: 2 }, cell: { userEnteredFormat: { wrapStrategy: "WRAP" } }, fields: WRAP_FIELD },
  }));
  return [...resize("COLUMNS", columnSizes, columns), ...resize("ROWS", rowSizes, exerciseRows.map((r) => [r, l.exerciseRow])), ...wraps];
}

/**
 * Plans the restyle of one file from one read (`RESTYLE_FIELDS`). Pure. `logoLive` says whether the logo's PNG
 * answers (see `logoUrlLive`): the Dashboard's logo bar is built only then, and is "present" when Dashboard A1
 * already holds its formula. When `unmapped` is not empty, `requests` is.
 *
 * A cell with no font of its own shows the sheet's default font (the read's `defaultFormat`): when that is Rubik it
 * needs nothing; otherwise (a dry run before the default-font write, or Google refused or ignored it) a cell with a
 * value or a fill is mapped as that font, an explicit Rubik. `restyleSheet` tries the default first (the requests
 * never hold it; see `DEFAULT_FONT_REQUEST`), so either way a second plan has nothing to do. Absent text colours
 * read as black; a cell with neither a value nor a fill keeps an absent text colour and font (there is nothing to see).
 */
export function planRestyle(read: RestyleRead, opts: { logoLive: boolean; batchCells?: number }): RestylePlan {
  const theme = themeOf(read);
  const defaultText = read.properties?.defaultFormat?.textFormat ?? {};
  const defaultSize = defaultText.fontSize ?? 10;
  const sheets = read.sheets ?? [];
  const unmapped: string[] = [];
  const units: SheetsRequest[][] = [];
  const tabs: RestyleTabReport[] = [];
  const words: string[] = [];
  const otherYellow: string[] = [];
  const protectedRanges: string[] = [];
  let logo: RestylePlan["logo"] = "skipped";
  let logoUpdated = false;
  let logbookLayout: RestyleReport["logbookLayout"] = "not planned";
  const allowed = read.properties?.importFunctionsExternalUrlAccessAllowed === true;

  for (const title of CLIENT_TABS) {
    const sheet = sheets.find((s) => s.properties.title === title);
    if (!sheet) {
      unmapped.push(`the file has no "${title}" tab`);
      continue;
    }
    const plan = planTab(sheet, theme, defaultText.fontFamily, defaultSize);
    tabs.push(plan.report);
    unmapped.push(...plan.misses.list());
    units.push(...plan.units);
    words.push(...plan.words);
    otherYellow.push(...plan.otherYellow);

    (sheet.protectedRanges ?? []).forEach((rule, i) => {
      if (rule.description === undefined || !/yellow/i.test(rule.description)) return;
      protectedRanges.push(`${title} rule ${i + 1}`);
      // Google empties a rule's unprotectedRanges when the fields mask names only the description (found when it
      // locked a client's open cells), so a rule with open ranges sends them back as read with both fields named.
      const open = rule.unprotectedRanges ?? [];
      const description = shaded(rule.description);
      units.push([
        open.length > 0
          ? { updateProtectedRange: { protectedRange: { protectedRangeId: rule.protectedRangeId, description, unprotectedRanges: open }, fields: "description,unprotectedRanges" } }
          : { updateProtectedRange: { protectedRange: { protectedRangeId: rule.protectedRangeId, description }, fields: "description" } },
      ]);
    });

    if (title === "Dashboard") {
      const present = logoPresent(plan.cells);
      if (present) {
        logo = "present";
        logoUpdated = present === "outdated";
        // As with a built bar, the access lands first, in the same batch as the picture's new formula.
        const unit = [...(allowed ? [] : [ALLOW_EXTERNAL_IMAGES_REQUEST]), ...(logoUpdated ? [logoUpdateRequest(sheet.properties.sheetId)] : [])];
        if (unit.length > 0) units.push(unit);
      }
      else if (opts.logoLive) {
        const bar = logoRequests(sheet, plan.cells);
        if (isUnmapped(bar)) unmapped.push(`${title}: ${bar.unmapped}`);
        else {
          logo = "built";
          // The access goes in the bar's own group, first, so the picture never lands without it.
          units.push(allowed ? bar : [ALLOW_EXTERNAL_IMAGES_REQUEST, ...bar]);
        }
      }
    }

    if (title === LOGBOOK_TAB) {
      const layout = logbookLayoutRequests(sheet, plan.cells);
      if (isUnmapped(layout)) unmapped.push(`${title}: ${layout.unmapped}`);
      else {
        logbookLayout = layout.length > 0 ? "changed" : "already";
        // Its own group: sizes and the names' wrap only, apart from the cell writes.
        if (layout.length > 0) units.push(layout);
      }
    }
  }

  const font = defaultText.fontFamily;
  // Cells with no font of their own show the default: without it they can't be mapped.
  if (font === undefined) unmapped.push("the file's default font is unknown (the read has no defaultFormat font)");
  const rubik = font === RESTYLE_MAP.fonts.body;
  const defaultFont: RestyleChange = { from: font ?? "none", to: rubik ? "unchanged" : RESTYLE_MAP.fonts.body, count: 1 };
  const absentFontCells = tabs.reduce((n, t) => n + t.absentFontCells, 0);
  const defaultFontNote = rubik
    ? `default font Rubik: ${absentFontCells} cells with no font of their own already show Rubik`
    : `default font ${font ?? "none"} -> Rubik: if Google takes it, ${absentFontCells} cells with no font of their own are left as they are; if not, those ${absentFontCells} get Rubik written`;

  // A stopped plan builds no bar, so the access follows the logo it reports, not the one it would have built.
  const shownLogo: RestylePlan["logo"] = unmapped.length > 0 && logo === "built" ? "skipped" : logo;
  const externalImages: RestyleReport["externalImages"] = shownLogo === "skipped" ? "not needed" : allowed ? "already on" : "switched on";
  const report: RestyleReport = { tabs, defaultFont, absentFontCells, defaultFontNote, protectedRanges, words, otherYellow, externalImages, logoUpdated, logbookLayout };
  if (unmapped.length > 0) return { report, unmapped, requests: [], batches: [], logo: shownLogo };
  return { report, unmapped, requests: units.flat(), batches: restyleBatches(units, opts.batchCells), logo };
}

/** Whether the logo's PNG is live: true only on a 200 with `image/png`. Never throws. */
export async function logoUrlLive(fetchFn: typeof fetch = fetch): Promise<boolean> {
  try {
    const res = await fetchFn(LOGO_URL, { method: "HEAD", redirect: "follow" });
    return res.status === 200 && (res.headers.get("content-type") ?? "").toLowerCase().startsWith("image/png");
  } catch {
    return false;
  }
}

/** How many cells a request writes (an `updateCells`), for cutting the requests into batches; 1 for anything else. */
const cellsIn = (r: SheetsRequest) => {
  const rows = (r.updateCells as { rows?: { values?: unknown[] }[] } | undefined)?.rows;
  return rows ? rows.reduce((n, row) => n + (row.values?.length ?? 0), 0) : 1;
};

/** Groups of requests in batches of at most `limit` cells, in order; a group is never split (one too big goes alone). */
export function restyleBatches(units: readonly (readonly SheetsRequest[])[], limit = BATCH_CELLS): SheetsRequest[][] {
  const batches: SheetsRequest[][] = [];
  let size = Infinity;
  for (const unit of units) {
    const n = unit.reduce((sum, r) => sum + cellsIn(r), 0);
    if (size + n > limit) {
      batches.push([]);
      size = 0;
    }
    batches.at(-1)!.push(...unit);
    size += n;
  }
  return batches;
}

/** Switches on the file's "Allow access" for pictures and imports from outside Google (what the logo needs). */
export const ALLOW_EXTERNAL_IMAGES_REQUEST: SheetsRequest = {
  updateSpreadsheetProperties: { properties: { importFunctionsExternalUrlAccessAllowed: true }, fields: "importFunctionsExternalUrlAccessAllowed" },
};

/**
 * The spreadsheet's default font as Rubik, so blank cells and cells added later aren't Calibri. Google's reference
 * calls `defaultFormat` read-only, so `restyleSheet` sends it first and alone and goes on if it is refused.
 */
export const DEFAULT_FONT_REQUEST: SheetsRequest = {
  updateSpreadsheetProperties: { properties: { defaultFormat: { textFormat: { fontFamily: RESTYLE_MAP.fonts.body } } }, fields: "defaultFormat.textFormat.fontFamily" },
};

export type RestyleResult = {
  plan: RestylePlan;
  applied: boolean;
  /**
   * With apply: the default-font write was taken ("set"; judged by reading the file again, so a write that timed out
   * but landed counts), refused or taken but not stored ("ignored"; either way the cells with no font of their own get
   * an explicit Rubik), or not needed ("already").
   */
  defaultFont?: "set" | "refused" | "ignored" | "already";
  /** Why Google refused the default-font write, when it did. */
  defaultFontError?: string;
  /**
   * After an apply: what a fresh plan of the file still finds to do (nothing when the restyle took), and the client-tab
   * cells whose bordered sides or border styles differ from before (colours aside), as "Tab!A1", at most
   * `BORDER_CHANGES_SHOWN`, with their count. The cell writes rewrite unchanged neighbours' borders as read, which is
   * safe only if Google reports a shared edge on both cells; this checks it did. And the client-tab protection rules
   * whose range, open ranges or editors differ from before, or that are gone or new (descriptions aside), as
   * "Tab rule N" (1-based within the tab, as `RestyleReport.protectedRanges` numbers them), with their count.
   */
  afterApply?: {
    requests: number;
    unmapped: string[];
    logo: RestylePlan["logo"];
    borderChanges: { count: number; cells: string[] };
    protectionChanges: { count: number; rules: string[] };
  };
};

const BORDER_CHANGES_SHOWN = 20;

/** Every client-tab cell's bordered sides and their styles ("top SOLID,left SOLID_MEDIUM"), by "Tab!A1". */
function borderShapes(read: RestyleRead): Map<string, string> {
  const shapes = new Map<string, string>();
  for (const sheet of read.sheets ?? []) {
    const tab = sheet.properties.title;
    if (!(CLIENT_TABS as readonly string[]).includes(tab)) continue;
    for (const block of sheet.data ?? []) {
      (block.rowData ?? []).forEach((rowData, i) => {
        (rowData.values ?? []).forEach((cell, j) => {
          const sides = Object.entries(cell.userEnteredFormat?.borders ?? {})
            .filter(([, b]) => b && (b.style ?? "NONE") !== "NONE")
            .map(([side, b]) => `${side} ${b.style}`)
            .sort()
            .join(",");
          if (sides !== "") shapes.set(`${tab}!${a1((block.startColumn ?? 0) + j, (block.startRow ?? 0) + i)}`, sides);
        });
      });
    }
  }
  return shapes;
}

/** The cells whose border shape differs between two reads. */
function borderChanges(before: RestyleRead, after: RestyleRead): { count: number; cells: string[] } {
  const a = borderShapes(before);
  const b = borderShapes(after);
  const changed = [...new Set([...a.keys(), ...b.keys()])].filter((at) => a.get(at) !== b.get(at));
  return { count: changed.length, cells: changed.slice(0, BORDER_CHANGES_SHOWN) };
}

/** Every client-tab protection rule's range, open ranges and editors as one comparable key, by tab and rule id. */
function protectionShapes(read: RestyleRead): Map<string, { label: string; shape: string }> {
  const shapes = new Map<string, { label: string; shape: string }>();
  for (const sheet of read.sheets ?? []) {
    const tab = sheet.properties.title;
    if (!(CLIENT_TABS as readonly string[]).includes(tab)) continue;
    (sheet.protectedRanges ?? []).forEach((rule, i) => {
      const editors = rule.editors ?? {};
      const shape = JSON.stringify([
        rangeKey(rule.range ?? {}),
        rule.namedRangeId ?? "",
        rule.warningOnly ?? false,
        [...new Set((editors.users ?? []).map((u) => u.toLowerCase()))].sort(),
        [...new Set((editors.groups ?? []).map((g) => g.toLowerCase()))].sort(),
        editors.domainUsersCanEdit ?? false,
        (rule.unprotectedRanges ?? []).map(rangeKey).sort(),
      ]);
      shapes.set(`${tab}\u0000${rule.protectedRangeId ?? `#${i}`}`, { label: `${tab} rule ${i + 1}`, shape });
    });
  }
  return shapes;
}

/**
 * A batch of the restyle failed. `protectionChanged` names the client-tab protection rules (as `protectionChanges`
 * labels them, never an email) that already differed from the first read when it stopped, if a read then showed any;
 * the caller words what to do about them, since that depends on the file.
 */
export class RestyleBatchError extends Error {
  constructor(
    message: string,
    cause: unknown,
    readonly protectionChanged?: string[],
  ) {
    super(message, { cause });
    this.name = "RestyleBatchError";
  }
}

/**
 * The protection rules whose shape differs between two reads, numbered as in the first read; a rule only in the first
 * is "(gone)", one only in the second "(new)".
 */
function protectionChanges(before: RestyleRead, after: RestyleRead): { count: number; rules: string[] } {
  const a = protectionShapes(before);
  const b = protectionShapes(after);
  const changed = [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k)?.shape !== b.get(k)?.shape);
  const label = (k: string) => (a.has(k) ? (b.has(k) ? a.get(k)!.label : `${a.get(k)!.label} (gone)`) : `${b.get(k)!.label} (new)`);
  return { count: changed.length, rules: changed.map(label) };
}

/**
 * Reads one file and plans its restyle. With `apply`, and nothing unmapped: sets the default font first, on its own
 * (a refusal is recorded, not thrown), reads and plans again (so cells with no font of their own get an explicit
 * Rubik only if the default didn't take), sends the plan's batches (each all-or-nothing, so a failure part-way
 * leaves some tabs done; running it again finishes them), then reads and plans once more, which should find nothing
 * to do, and compares the borders' shape and the protection rules with the first read. Without `apply`, or when anything is unmapped, writes
 * nothing; `plan` is then the dry run.
 */
export async function restyleSheet(api: GoogleApi, fileId: string, { apply, logoLive }: { apply: boolean; logoLive: boolean }): Promise<RestyleResult> {
  const read = async () => (await api("GET", `${SHEETS}/${fileId}?fields=${encodeURIComponent(RESTYLE_FIELDS)}`)) as RestyleRead;
  const send = (requests: SheetsRequest[]) => api("POST", `${SHEETS}/${fileId}:batchUpdate`, { requests });
  const isRubik = (r: RestyleRead) => r.properties?.defaultFormat?.textFormat?.fontFamily === RESTYLE_MAP.fonts.body;
  const first = await read();
  let plan = planRestyle(first, { logoLive });
  if (!apply || plan.unmapped.length > 0) return { plan, applied: false };

  let defaultFont: NonNullable<RestyleResult["defaultFont"]> = "already";
  let defaultFontError: string | undefined;
  if (!isRubik(first)) {
    try {
      await send([DEFAULT_FONT_REQUEST]);
    } catch (e) {
      defaultFontError = printableError(e);
    }
    const fresh = await read();
    // Judged by the read: an error (a timeout, say) may still have landed, and a success may not have been stored.
    if (isRubik(fresh)) {
      defaultFont = "set";
      defaultFontError = undefined;
    } else defaultFont = defaultFontError === undefined ? "ignored" : "refused";
    plan = planRestyle(fresh, { logoLive });
    if (plan.unmapped.length > 0) return { plan, applied: defaultFont === "set", defaultFont, ...(defaultFontError === undefined ? {} : { defaultFontError }) };
  }
  const outcome = { defaultFont, ...(defaultFontError === undefined ? {} : { defaultFontError }) };
  if (plan.requests.length === 0) return { plan, applied: defaultFont === "set", ...outcome, afterApply: { requests: 0, unmapped: [], logo: plan.logo, borderChanges: { count: 0, cells: [] }, protectionChanges: { count: 0, rules: [] } } };

  for (const [i, requests] of plan.batches.entries()) {
    try {
      await send(requests);
    } catch (e) {
      // A re-run compares with its own first read, so a protection rule broken by the batches before this one is said now.
      let protectionChanged: string[] | undefined;
      try {
        const changed = protectionChanges(first, await read());
        if (changed.count > 0) protectionChanged = changed.rules;
      } catch {
        // Best effort: the batch's own error is the one to report.
      }
      throw new RestyleBatchError(`restyling failed at batch ${i + 1} of ${plan.batches.length}; ${i} batch${i === 1 ? "" : "es"} before it were applied, and running the restyle again picks up where it stopped (${printableError(e)})`, e, protectionChanged);
    }
  }
  const last = await read();
  const again = planRestyle(last, { logoLive });
  return { plan, applied: true, ...outcome, afterApply: { requests: again.requests.length, unmapped: again.unmapped, logo: again.logo, borderChanges: borderChanges(first, last), protectionChanges: protectionChanges(first, last) } };
}
