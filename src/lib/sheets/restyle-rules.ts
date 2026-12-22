import { MAX_MEALS, SLOTS } from "../plan/types";
import { DAY_TAB, mealFirstRow } from "./day-tab-cells";
import { END_COLUMN, FIRST_COLUMN } from "./highlight";
import type { Border, ColorStyle, RestyleRead, RestyleTextFormat, Rgb } from "./restyle-read";

/**
 * The guide's "Plan sheet" mapping as data (`RESTYLE_MAP`), and the rules that say what one fill, text colour, font or
 * border becomes. Pure; anything the guide does not cover comes back as `Unmapped`.
 */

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
export const OLD_HAND_HIGHLIGHT = "#D9EAD3";
const WRITTEN_IN = RESTYLE_MAP.rows.find((r) => r.cells === "Cells written in")!;
const DAY_TABS = new Set<string>(Object.values(DAY_TAB));
/** The food slot rows of a day tab, zero-based. */
const FOOD_ROWS = new Set(Array.from({ length: MAX_MEALS }, (_, m) => SLOTS.map((_, i) => mealFirstRow(m + 1) + i - 1)).flat());
/** Whether a cell (zero-based) is in C:E of a day tab's food slot rows, where the old hand highlight was used. */
export const isFoodSlotCell = (tab: string, row: number, column: number) => DAY_TABS.has(tab) && FOOD_ROWS.has(row) && column >= FIRST_COLUMN && column < END_COLUMN;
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
export const styleOf = (hex: string): ColorStyle => ({ rgbColor: rgbOf(hex) });

export type Theme = Map<string, string>;
export const themeOf = (read: RestyleRead): Theme =>
  new Map((read.properties?.spreadsheetTheme?.themeColors ?? []).flatMap((t) => (t.colorType && t.color?.rgbColor ? [[t.colorType, hexOfRgb(t.color.rgbColor)]] : [])));

/**
 * A colour as hex, the Style field winning over the old one; a theme colour through the file's theme ("theme X" when
 * the theme lacks it, which nothing maps). Undefined when neither is set.
 */
export function colourOf(theme: Theme, style: ColorStyle | undefined, old: Rgb | undefined): string | undefined {
  if (style?.rgbColor) return canon(hexOfRgb(style.rgbColor));
  if (style?.themeColor) {
    const hex = theme.get(style.themeColor);
    return hex === undefined ? `theme ${style.themeColor}` : canon(hex);
  }
  return old ? canon(hexOfRgb(old)) : undefined;
}

// --- The rules ------------------------------------------------------------------------------------------------------

export type Unmapped = { unmapped: string };
export const isUnmapped = (x: unknown): x is Unmapped => typeof x === "object" && x !== null && "unmapped" in x;

/** What a fill becomes and the row its text follows ("unfilled" keeps no fill; "swatch" keeps fill and black text). */
export type FillPlan = { kind: "unfilled" } | { kind: "swatch"; fill: string } | { kind: "row"; fill: string; row: Row };
/** `foodSlot`: the cell is in C:E of a day tab's food slot rows, where the old hand highlight is known. */
export function planFill(fill: string | undefined, tab: string, foodSlot = false): FillPlan | Unmapped {
  if (fill === undefined) return { kind: "unfilled" };
  if (fill === OLD_HAND_HIGHLIGHT && foodSlot) return { kind: "row", fill: WRITTEN_IN.fill, row: WRITTEN_IN };
  const row = ROW_BY_TODAY.get(fill) ?? ROW_BY_NEW.get(fill);
  if (row) return { kind: "row", fill: ROW_BY_TODAY.has(fill) ? row.fill : fill, row };
  if (tab === RESTYLE_MAP.warmSwatchTab && (RESTYLE_MAP.warmSwatches as readonly string[]).includes(fill)) return { kind: "swatch", fill };
  return { unmapped: `fill ${fill}` };
}
export const newFillOf = (p: FillPlan) => (p.kind === "unfilled" ? undefined : p.fill);
export const rowText = (p: FillPlan) => (p.kind === "row" ? p.row.text : RESTYLE_MAP.unfilledText);

/**
 * A text colour's new value on a cell whose fill today is `fill` and becomes `plan`, by the guide's text rules.
 * Unfilled counts as white for matching and for the grey and teal rules.
 */
export function planText(text: string, fill: string | undefined, plan: FillPlan): string | Unmapped {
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

export type Font = { fontFamily?: string; fontSize?: number; bold?: boolean; italic?: boolean };
export const FONT_KEYS = ["fontFamily", "fontSize", "bold", "italic"] as const;
/**
 * A font's new form (family set; size, bold and italic as they end up), or null when it stays. An absent family
 * stays absent here: the caller passes the sheet's default family in its place where it counts (see `planTab`).
 * `defaultSize` stands in for an absent size in the Oswald rules.
 */
export function planFont(font: Font, defaultSize: number): Font | null | Unmapped {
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
export const sameFontPart = (key: keyof Font, a: unknown, b: unknown) => (key === "bold" || key === "italic" ? (a ?? false) === (b ?? false) : a === b);
/** A run's own format as one label ("Lexend 9 bold #0F7B83", "link underline #1155CC"); "plain" when it has none. */
export function runFormatName(format: RestyleTextFormat): string {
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
export const fontName = (f: Font) => [f.fontFamily ?? "(default)", f.fontSize ?? "", f.bold ? "bold" : "", f.italic ? "italic" : ""].filter((x) => x !== "").join(" ");

type BorderPlan = { border: Border; from: string; to: string } | Unmapped;
export function planBorder(theme: Theme, b: Border): BorderPlan {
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
