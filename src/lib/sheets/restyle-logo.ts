import { gridRange } from "./a1";
import type { GridRange } from "./protection";
import type { RestyleCell, RestyleSheet } from "./restyle-read";
import { RESTYLE_MAP, type Unmapped, styleOf } from "./restyle-rules";
import type { SheetsRequest } from "./sheet-write";

/** The Dashboard's logo bar: whether it is there, and the requests that build it or renew its picture. Pure. */

/** The PNG the Dashboard's logo bar shows; `=IMAGE()` can show it only once it is live. */
export const LOGO_URL = "https://777training.com/brand/logo-wordmark-on-dark-675.png";
/**
 * Dashboard A1's formula in the logo bar: mode 1, fit to the cell keeping its shape. Mode 4 at a set size (44 x
 * 225 px, the site header's size at the time) was resized by Google and looked soft on a laptop scaled to 150%.
 */
export const LOGO_FORMULA = `=IMAGE("${LOGO_URL}", 1)`;
/** The bar's earlier formula: a bar holding it is rewritten to `LOGO_FORMULA` (A1's formula only). */
const OLD_LOGO_FORMULA = `=IMAGE("${LOGO_URL}", 4, 44, 225)`;

/** Switches on the file's "Allow access" for pictures and imports from outside Google (what the logo needs). */
export const ALLOW_EXTERNAL_IMAGES_REQUEST: SheetsRequest = {
  updateSpreadsheetProperties: { properties: { importFunctionsExternalUrlAccessAllowed: true }, fields: "importFunctionsExternalUrlAccessAllowed" },
};

/** Whether a formula is `expected` (spaces and case aside). */
const sameFormula = (formula: string | undefined, expected: string) => formula !== undefined && formula.replace(/\s+/g, "").toLowerCase() === expected.replace(/\s+/g, "").toLowerCase();
/** Whether a formula is the logo bar's, today's or the old one. */
const isLogoFormula = (formula: string | undefined) => sameFormula(formula, LOGO_FORMULA) || sameFormula(formula, OLD_LOGO_FORMULA);

const sameRange = (m: GridRange, c1: number, c2: number) => (m.startRowIndex ?? 0) === 0 && m.endRowIndex === 1 && (m.startColumnIndex ?? 0) === c1 && m.endColumnIndex === c2;

/**
 * Whether the Dashboard's logo bar is there: A1 holds its formula and D1 its title (both, so a run that stopped
 * between them builds it again). "outdated" when A1 holds the old formula (`OLD_LOGO_FORMULA`).
 */
export function logoPresent(cells: Map<string, RestyleCell>): "present" | "outdated" | false {
  const formula = cells.get("A1")?.userEnteredValue?.formulaValue;
  if (!isLogoFormula(formula) || cells.get("D1")?.userEnteredValue?.stringValue !== RESTYLE_MAP.logo.title) return false;
  return sameFormula(formula, LOGO_FORMULA) ? "present" : "outdated";
}

/** Rewrites only Dashboard A1's formula to `LOGO_FORMULA`, for a bar holding the old one; its format stays. */
export const logoUpdateRequest = (sheetId: number): SheetsRequest => ({
  updateCells: { range: gridRange(sheetId, "A1"), rows: [{ values: [{ userEnteredValue: { formulaValue: LOGO_FORMULA } }] }], fields: "userEnteredValue" },
});

/**
 * The logo bar's requests, in the order they must land (merges, D1's title, then A1's image, so A1 holding the formula
 * means the rest is done), or why it can't be built. Row 1's merges must be the template's A1:J1, or A1:C1 and D1:J1
 * (a bar part-built); B1:C1 and E1:J1 must be empty, A1 empty, the title or the formula, and D1 empty or the title, as
 * merging keeps only each range's first value.
 */
export function logoRequests(sheet: RestyleSheet, cells: Map<string, RestyleCell>): SheetsRequest[] | Unmapped {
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
  return [
    ...(before
      ? [{ unmergeCells: { range: gridRange(sheetId, "A1:J1") } }, { mergeCells: { range: gridRange(sheetId, "A1:C1"), mergeType: "MERGE_ALL" } }, { mergeCells: { range: gridRange(sheetId, "D1:J1"), mergeType: "MERGE_ALL" } }]
      : []),
    { updateDimensionProperties: { range: { sheetId, dimension: "ROWS", startIndex: 0, endIndex: 1 }, properties: { pixelSize: l.rowHeight }, fields: "pixelSize" } },
    {
      updateCells: {
        range: gridRange(sheetId, "D1"),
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
        range: gridRange(sheetId, "A1"),
        rows: [{ values: [{ userEnteredValue: { formulaValue: LOGO_FORMULA }, userEnteredFormat: { backgroundColorStyle: styleOf(l.barFill), horizontalAlignment: "LEFT", verticalAlignment: "MIDDLE" } }] }],
        fields: "userEnteredValue,userEnteredFormat.backgroundColorStyle,userEnteredFormat.horizontalAlignment,userEnteredFormat.verticalAlignment",
      },
    },
  ];
}
