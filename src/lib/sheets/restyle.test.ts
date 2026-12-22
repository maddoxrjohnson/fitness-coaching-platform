import { isDeepStrictEqual } from "node:util";
import { describe, expect, it } from "vitest";
import { cellIndex } from "./a1";
import { CLIENT_TABS } from "./client-file";
import type { GoogleApi } from "./google-api-type";
import { HIGHLIGHT_FILL, HIGHLIGHT_MARKER } from "./highlight";
import { DEFAULT_FONT_REQUEST, RestyleBatchError, logoUrlLive, restyleSheet } from "./restyle";
import { WRAP_FIELD } from "./restyle-logbook";
import { ALLOW_EXTERNAL_IMAGES_REQUEST, LOGO_FORMULA, LOGO_URL } from "./restyle-logo";
import { planRestyle, restyleBatches } from "./restyle-plan";
import type { RestyleCell, RestyleRead, RestyleSheet, RestyleTextFormat } from "./restyle-read";
import { rgbOf } from "./restyle-rules";
import { CELL_FORMAT_FIELDS, conditionWritable } from "./restyle-tab";
import type { SheetsRequest } from "./sheet-write";

// --- Fixture helpers ------------------------------------------------------------------------------------------------

type Rgb = { red?: number; green?: number; blue?: number };
/** A colour as the API returns it: black as {} (zeros left out), others as floats. */
const api = (hex: string): Rgb => {
  const c = rgbOf(hex);
  return Object.fromEntries(Object.entries(c).filter(([, v]) => v !== 0));
};
const both = (hex: string) => ({ old: api(hex), style: { rgbColor: api(hex) } });

type CellSpec = { fill?: string; text?: string; font?: string; size?: number; bold?: boolean; italic?: boolean; value?: string; borders?: RestyleCell["userEnteredFormat"] extends infer F ? F extends { borders?: infer B } ? B : never : never; runs?: RestyleCell["textFormatRuns"]; link?: string };
/** A cell as the API returns it: old and Style colour fields both set, a value unless left out. */
function cell(spec: CellSpec = {}): RestyleCell {
  const format: NonNullable<RestyleCell["userEnteredFormat"]> = {};
  if (spec.fill) Object.assign(format, { backgroundColor: both(spec.fill).old, backgroundColorStyle: both(spec.fill).style });
  const text: RestyleTextFormat = {};
  if (spec.text) Object.assign(text, { foregroundColor: both(spec.text).old, foregroundColorStyle: both(spec.text).style });
  if (spec.font) text.fontFamily = spec.font;
  if (spec.size) text.fontSize = spec.size;
  if (spec.bold !== undefined) text.bold = spec.bold;
  if (spec.italic !== undefined) text.italic = spec.italic;
  if (spec.link) text.link = { uri: spec.link };
  if (Object.keys(text).length > 0) format.textFormat = text;
  if (spec.borders) format.borders = spec.borders;
  const out: RestyleCell = { userEnteredValue: { stringValue: spec.value ?? "x" } };
  if (Object.keys(format).length > 0) out.userEnteredFormat = format;
  if (spec.runs) out.textFormatRuns = spec.runs;
  return out;
}

/** A tab whose rows are the given cells, from A1; extras over the top. */
const tab = (title: string, sheetId: number, rows: RestyleCell[][] = [[cell({ fill: "#FFF4CC", text: "#000000", font: "Lexend", size: 11 })]], extra: Partial<RestyleSheet> = {}): RestyleSheet => ({
  properties: { sheetId, title, tabColor: api("#0F7B83"), tabColorStyle: { rgbColor: api("#0F7B83") } },
  data: [{ rowMetadata: rows.map(() => ({ pixelSize: 21 })), rowData: rows.map((values) => ({ values })) }],
  ...extra,
});

/** The Logbook's grid: 372 columns (A-F, 52 weeks of seven from G, then NG and NH) and 95 rows. */
const LOGBOOK_COLUMNS = 372;
const LOGBOOK_ROWS = 95;
/** The 0-based rows of the seven blocks' nine exercise rows (rows 7-15 + 13k). */
const EXERCISE_ROWS = Array.from({ length: 7 }, (_, k) => Array.from({ length: 9 }, (_, i) => 6 + 13 * k + i)).flat();
/** Column widths: "approved" is the phone layout, "today" the test sheet's before it; NG and NH are something else. */
function logbookWidths(layout: "approved" | "today"): number[] {
  const frozen = layout === "approved" ? [24, 158, 40, 36, 58, 6] : [30, 281, 62, 46, 62, 11];
  return Array.from({ length: LOGBOOK_COLUMNS }, (_, c) => (c < 6 ? frozen[c] : c >= 370 ? 100 : (c - 6) % 7 === 6 ? 11 : layout === "approved" ? 40 : 50));
}
/** The real files' week headings at G4 and MZ4 (the first and last weeks). */
const G4_FORMULA = `="WEEK 1"&IF('Daily Tracker'!$B$6="","","  ("&TEXT('Daily Tracker'!$B$6+0,"m/d")&")")`;
const MZ4_FORMULA = `="WEEK 52"&IF('Daily Tracker'!$B$6="","","  ("&TEXT('Daily Tracker'!$B$6+357,"m/d")&")")`;
/** A cell already in the new look (no write): a value, the new black text, Rubik. */
const settled = (value: string): RestyleCell => cell({ value, text: "#0C0F0D", font: "Rubik" });
/**
 * A Logbook shaped like the template's: 6 frozen columns, row 5's headings, the WEEK 1 and WEEK 52 heading formulas at G4 and MZ4, and
 * the given layout (default the approved one: sizes and wrapped exercise names); `rows` go over the top from A1.
 */
function logbook(sheetId: number, rows: RestyleCell[][] = [[cell({ fill: "#FFF4CC", text: "#000000", font: "Lexend", size: 11 })]], extra: Partial<RestyleSheet> = {}, layout: "approved" | "today" = "approved"): RestyleSheet {
  const grid: RestyleCell[][] = Array.from({ length: LOGBOOK_ROWS }, () => []);
  grid[3][6] = { ...settled(""), userEnteredValue: { formulaValue: G4_FORMULA } };
  grid[3][363] = { ...settled(""), userEnteredValue: { formulaValue: MZ4_FORMULA } };
  grid[4] = ["#", "Exercise", "WU sets", "Sets", "Reps"].map(settled);
  if (layout === "approved") for (const r of EXERCISE_ROWS) grid[r][1] = { userEnteredFormat: { wrapStrategy: "WRAP" } };
  rows.forEach((values, r) => values.forEach((c, j) => (grid[r][j] = c)));
  const base = tab("Logbook", sheetId, grid.map((row) => Array.from(row, (c) => c ?? {})));
  return {
    ...base,
    properties: { ...base.properties, gridProperties: { frozenRowCount: 2, frozenColumnCount: 6 } },
    data: [{ ...base.data![0], rowMetadata: grid.map((_, r) => ({ pixelSize: EXERCISE_ROWS.includes(r) ? (layout === "approved" ? 42 : 28) : 21 })), columnMetadata: logbookWidths(layout).map((pixelSize) => ({ pixelSize })) }],
    ...extra,
  };
}

/** The nine client tabs (each one cell unless given; the Logbook in its template shape) and a Coaching tab holding colours nothing maps. */
function file(tabs: Partial<Record<string, { rows?: RestyleCell[][]; extra?: Partial<RestyleSheet> }>> = {}): RestyleRead {
  return {
    properties: {
      defaultFormat: { textFormat: { fontFamily: "Calibri", fontSize: 11 } },
      spreadsheetTheme: { themeColors: [{ colorType: "TEXT", color: { rgbColor: {} } }, { colorType: "ACCENT5", color: { rgbColor: api("#4BACC6") } }] },
    },
    sheets: [
      ...CLIENT_TABS.map((title, i) => (title === "Logbook" ? logbook(i + 1, tabs[title]?.rows, tabs[title]?.extra) : tab(title, i + 1, tabs[title]?.rows, tabs[title]?.extra))),
      tab("Coaching", 99, [[cell({ fill: "#123456", text: "#654321", font: "Comic Sans MS" })]], { properties: { sheetId: 99, title: "Coaching", tabColor: api("#23272E") } }),
    ],
  };
}

// --- A small applier: what Google would do with the plan's requests -------------------------------------------------

const hexOf = (c: Rgb | undefined) => (c ? `#${[c.red, c.green, c.blue].map((v) => Math.round((v ?? 0) * 255).toString(16).padStart(2, "0")).join("").toUpperCase()}` : undefined);

function setPath(target: Record<string, unknown>, path: string[], value: unknown) {
  const [head, ...rest] = path;
  if (rest.length === 0) {
    if (value === undefined) delete target[head];
    else target[head] = structuredClone(value);
    return;
  }
  const next = (target[head] ??= {}) as Record<string, unknown>;
  setPath(next, rest, value);
  if (Object.keys(next).length === 0) delete target[head];
}
const getPath = (source: unknown, path: string[]): unknown => path.reduce<unknown>((v, k) => (v as Record<string, unknown> | undefined)?.[k], source);

/** The masked fields written; a Style colour also replaces its old field, as Google keeps one colour. */
function writeCell(target: RestyleCell, data: Record<string, unknown>, fields: string[]) {
  for (const field of fields) {
    const path = field.split(".");
    setPath(target as Record<string, unknown>, path, getPath(data, path));
    if (field.endsWith("ColorStyle")) setPath(target as Record<string, unknown>, [...path.slice(0, -1), path.at(-1)!.replace(/Style$/, "")], undefined);
  }
}

type Range = { sheetId?: number; startRowIndex?: number; endRowIndex?: number; startColumnIndex?: number; endColumnIndex?: number };
function apply(read: RestyleRead, requests: readonly SheetsRequest[]): RestyleRead {
  const out = structuredClone(read);
  const sheet = (id: number | undefined) => out.sheets!.find((s) => s.properties.sheetId === (id ?? 0))!;
  for (const request of requests) {
    const [kind, body] = Object.entries(request)[0] as [string, Record<string, unknown>];
    if (kind === "updateCells") {
      const range = body.range as Range;
      const s = sheet(range.sheetId);
      const grid = s.data![0].rowData!;
      const fields = String(body.fields).split(",");
      (body.rows as { values: Record<string, unknown>[] }[]).forEach((row, i) => {
        const r = (range.startRowIndex ?? 0) + i;
        while (grid.length <= r) grid.push({ values: [] });
        const values = (grid[r].values ??= []);
        row.values.forEach((data, j) => {
          const c = (range.startColumnIndex ?? 0) + j;
          while (values.length <= c) values.push({});
          writeCell(values[c], data, fields);
        });
      });
    } else if (kind === "updateConditionalFormatRule") {
      sheet(body.sheetId as number).conditionalFormats![body.index as number] = structuredClone(body.rule) as never;
    } else if (kind === "updateSheetProperties") {
      const props = body.properties as RestyleSheet["properties"];
      const s = sheet(props.sheetId);
      for (const f of String(body.fields).split(",")) {
        setPath(s.properties as never, [f], (props as Record<string, unknown>)[f]);
        if (f.endsWith("Style")) setPath(s.properties as never, [f.replace(/Style$/, "")], undefined);
      }
    } else if (kind === "updateSpreadsheetProperties") {
      const path = String(body.fields).split(".");
      setPath(out.properties as never, path, getPath(body.properties, path));
    } else if (kind === "updateProtectedRange") {
      // As Google does: a mask without unprotectedRanges empties them all the same.
      const rule = body.protectedRange as { protectedRangeId: number; description: string; unprotectedRanges?: Range[] };
      const fields = String(body.fields).split(",");
      for (const s of out.sheets!)
        for (const p of s.protectedRanges ?? [])
          if (p.protectedRangeId === rule.protectedRangeId) {
            p.description = rule.description;
            if (fields.includes("unprotectedRanges") && rule.unprotectedRanges?.length) p.unprotectedRanges = structuredClone(rule.unprotectedRanges);
            else delete p.unprotectedRanges;
          }
    } else if (kind === "updateChartSpec") {
      for (const s of out.sheets!) for (const c of s.charts ?? []) if (c.chartId === body.chartId) c.spec = structuredClone(body.spec) as never;
    } else if (kind === "updateBanding") {
      const band = body.bandedRange as { bandedRangeId: number } & Record<string, unknown>;
      for (const s of out.sheets!) for (const b of s.bandedRanges ?? []) if (b.bandedRangeId === band.bandedRangeId) for (const f of String(body.fields).split(",")) (b as Record<string, unknown>)[f] = structuredClone(band[f]);
    } else if (kind === "unmergeCells") {
      const r = body.range as Range;
      const s = sheet(r.sheetId);
      s.merges = (s.merges ?? []).filter((m) => !((m.startRowIndex ?? 0) >= (r.startRowIndex ?? 0) && m.endRowIndex! <= r.endRowIndex! && (m.startColumnIndex ?? 0) >= (r.startColumnIndex ?? 0) && m.endColumnIndex! <= r.endColumnIndex!));
    } else if (kind === "mergeCells") {
      const r = body.range as Range;
      (sheet(r.sheetId).merges ??= []).push(structuredClone(r));
    } else if (kind === "updateDimensionProperties") {
      const r = body.range as { sheetId: number; dimension: "ROWS" | "COLUMNS"; startIndex: number; endIndex: number };
      expect(body.fields).toBe("pixelSize");
      const meta = sheet(r.sheetId).data![0][r.dimension === "COLUMNS" ? "columnMetadata" : "rowMetadata"]!;
      for (let i = r.startIndex; i < r.endIndex; i++) meta[i].pixelSize = (body.properties as { pixelSize: number }).pixelSize;
    } else if (kind === "repeatCell") {
      const range = body.range as Range;
      const grid = sheet(range.sheetId).data![0].rowData!;
      for (let r = range.startRowIndex!; r < range.endRowIndex!; r++) {
        const values = (grid[r].values ??= []);
        for (let c = range.startColumnIndex!; c < range.endColumnIndex!; c++) writeCell((values[c] ??= {}), body.cell as Record<string, unknown>, String(body.fields).split(","));
      }
    } else throw new Error(`the applier does not know ${kind}`);
  }
  return out;
}

const at = (read: RestyleRead, title: string, a1: string): RestyleCell => {
  const { row, column } = cellIndex(a1);
  return read.sheets!.find((s) => s.properties.title === title)!.data![0].rowData![row]?.values?.[column] ?? {};
};
const fillAt = (read: RestyleRead, title: string, a1: string) => {
  const f = at(read, title, a1).userEnteredFormat;
  return hexOf(f?.backgroundColorStyle?.rgbColor ?? f?.backgroundColor);
};
const textAt = (read: RestyleRead, title: string, a1: string) => {
  const t = at(read, title, a1).userEnteredFormat?.textFormat;
  return hexOf(t?.foregroundColorStyle?.rgbColor ?? t?.foregroundColor);
};
const fontAt = (read: RestyleRead, title: string, a1: string) => {
  const t = at(read, title, a1).userEnteredFormat?.textFormat ?? {};
  return { fontFamily: t.fontFamily, fontSize: t.fontSize, bold: t.bold, italic: t.italic };
};
/** Plans `read`, applies the requests, and returns the plan and the file after. */
function restyled(read: RestyleRead, logoLive = false) {
  const plan = planRestyle(read, { logoLive });
  return { plan, after: apply(read, plan.requests) };
}

const ROWS: [string, string, string][] = [
  ["#FFFFFF", "#FFFFFF", "#0C0F0D"],
  ["#23272E", "#0C0F0D", "#F1F3EE"],
  ["#0F7B83", "#17382A", "#F1F3EE"],
  ["#DFE7EA", "#DCE6DF", "#17382A"],
  ["#EDF1F3", "#E6EEE9", "#0C0F0D"],
  ["#FFF4CC", "#F1F3EE", "#0C0F0D"],
  ["#E5F2F3", "#FFFFFF", "#17382A"],
  ["#D7EEE9", "#CFE3D6", "#0F3220"],
  ["#FCE4D6", "#FBE3E1", "#9E1420"],
  ["#F2F5F6", "#FFFFFF", "#0C0F0D"],
  ["#FCE8C4", "#FCEFD2", "#5C4300"],
  ["#4BACC6", "#2F5A46", "#F1F3EE"],
];
const DARK_TODAY = new Set(["#23272E", "#0F7B83", "#4BACC6"]);

// --- Tests ----------------------------------------------------------------------------------------------------------

describe("planRestyle: fills and text", () => {
  it("maps every row of the fill table, black text (and white on the dark fills) taking the row's text", () => {
    const row = ROWS.map(([today]) => cell({ fill: today, text: DARK_TODAY.has(today) ? "#FFFFFF" : "#000000" }));
    const { plan, after } = restyled(file({ Dashboard: { rows: [row] } }));
    expect(plan.unmapped).toEqual([]);
    ROWS.forEach(([, fill, text], i) => {
      const a1 = `${String.fromCharCode(65 + i)}1`;
      expect([fillAt(after, "Dashboard", a1), textAt(after, "Dashboard", a1)]).toEqual([fill, text]);
    });
  });

  it("gives today's other text colours the row's text: #0B4F54, #1F4E78, and absent (black)", () => {
    const absent = cell({ fill: "#D7EEE9" });
    const { after } = restyled(file({ "Daily Tracker": { rows: [[cell({ fill: "#FFF4CC", text: "#0B4F54" }), cell({ fill: "#D7EEE9", text: "#1F4E78" }), absent]] } }));
    expect(textAt(after, "Daily Tracker", "A1")).toBe("#0C0F0D");
    expect(textAt(after, "Daily Tracker", "B1")).toBe("#0F3220");
    expect(textAt(after, "Daily Tracker", "C1")).toBe("#0F3220");
  });

  it("keeps unfilled cells unfilled, their text #0C0F0D, and leaves an empty unformatted cell alone", () => {
    const empty: RestyleCell = {};
    const { plan, after } = restyled(file({ Supplements: { rows: [[cell({ text: "#000000" }), cell({}), empty, cell({ fill: "#FFF4CC", text: "#000000" })]] } }));
    expect(fillAt(after, "Supplements", "A1")).toBeUndefined();
    expect(at(after, "Supplements", "A1").userEnteredFormat?.backgroundColorStyle).toBeUndefined();
    expect(textAt(after, "Supplements", "A1")).toBe("#0C0F0D");
    expect(textAt(after, "Supplements", "B1")).toBe("#0C0F0D");
    expect(at(after, "Supplements", "C1")).toEqual({});
    expect(plan.report.tabs.find((t) => t.tab === "Supplements")!.cellsChanged).toBe(3);
  });

  it("resolves a theme colour through the file's theme", () => {
    const themed: RestyleCell = { userEnteredValue: { stringValue: "x" }, userEnteredFormat: { backgroundColorStyle: { themeColor: "ACCENT5" }, backgroundColor: api("#4BACC6"), textFormat: { foregroundColorStyle: { themeColor: "TEXT" } } } };
    const { plan, after } = restyled(file({ "Food Swaps": { rows: [[themed]] } }));
    expect(plan.unmapped).toEqual([]);
    expect(fillAt(after, "Food Swaps", "A1")).toBe("#2F5A46");
    // TEXT is black in the theme; on a dark fill black takes the row's text.
    expect(textAt(after, "Food Swaps", "A1")).toBe("#F1F3EE");
  });

  it("reads the Style field over the old one, and writes the Style field", () => {
    const c = cell({ fill: "#FFF4CC", text: "#000000" });
    c.userEnteredFormat!.backgroundColor = api("#123456");
    const plan = planRestyle(file({ Logbook: { rows: [[c]] } }), { logoLive: false });
    expect(plan.unmapped).toEqual([]);
    const write = plan.requests.find((r) => "updateCells" in r && (r.updateCells as { range: Range }).range.sheetId === 6)!;
    const data = (write.updateCells as { rows: { values: RestyleCell[] }[] }).rows[0].values[0];
    expect(hexOf(data.userEnteredFormat!.backgroundColorStyle!.rgbColor)).toBe("#F1F3EE");
    expect(data.userEnteredFormat!.backgroundColor).toBeUndefined();
  });

  it("takes a read colour within rounding of the mapping's (the API's floats)", () => {
    const c: RestyleCell = { userEnteredValue: { stringValue: "x" }, userEnteredFormat: { backgroundColorStyle: { rgbColor: { red: 1, green: 0.9568, blue: 0.8 } } } };
    const { plan, after } = restyled(file({ Dashboard: { rows: [[c]] } }));
    expect(plan.unmapped).toEqual([]);
    expect(fillAt(after, "Dashboard", "A1")).toBe("#F1F3EE");
  });

  it("keeps hidden helpers hidden: text matching its fill follows the new fill, white on white and white on no fill stay", () => {
    const { after } = restyled(file({ "High Day": { rows: [[cell({ fill: "#E5F2F3", text: "#E5F2F3" }), cell({ fill: "#FFFFFF", text: "#FFFFFF" }), cell({ text: "#FFFFFF" }), cell({ fill: "#D7EEE9", text: "#D7EEE9" })]] } }));
    expect([fillAt(after, "High Day", "A1"), textAt(after, "High Day", "A1")]).toEqual(["#FFFFFF", "#FFFFFF"]);
    expect([fillAt(after, "High Day", "B1"), textAt(after, "High Day", "B1")]).toEqual(["#FFFFFF", "#FFFFFF"]);
    expect([fillAt(after, "High Day", "C1"), textAt(after, "High Day", "C1")]).toEqual([undefined, "#FFFFFF"]);
    expect([fillAt(after, "High Day", "D1"), textAt(after, "High Day", "D1")]).toEqual(["#CFE3D6", "#CFE3D6"]);
  });

  it("makes grey #5E7166 on white, paper or no fill only; on any other fill grey takes the cell's text", () => {
    const { after } = restyled(file({ "Low Day": { rows: [[cell({ text: "#808080" }), cell({ fill: "#FFFFFF", text: "#808080" }), cell({ fill: "#FFF4CC", text: "#808080" }), cell({ fill: "#EDF1F3", text: "#808080" }), cell({ fill: "#DFE7EA", text: "#808080" })]] } }));
    expect(["A1", "B1", "C1", "D1", "E1"].map((a) => textAt(after, "Low Day", a))).toEqual(["#5E7166", "#5E7166", "#5E7166", "#0C0F0D", "#17382A"]);
  });

  it("makes teal text on white #17382A", () => {
    const { after } = restyled(file({ "Daily Tracker": { rows: [[cell({ text: "#0F7B83" }), cell({ fill: "#FFFFFF", text: "#0F7B83" }), cell({ fill: "#D7EEE9", text: "#0F7B83" })]] } }));
    expect(["A1", "B1", "C1"].map((a) => textAt(after, "Daily Tracker", a))).toEqual(["#17382A", "#17382A", "#0F3220"]);
  });

  it("leaves the Training Plan's warm swatches and their black text, but stops on one anywhere else", () => {
    const swatch = () => cell({ fill: "#F4B6B6", text: "#000000", font: "Lexend", size: 11 });
    const { plan, after } = restyled(file({ "Training Plan": { rows: [[swatch()]] } }));
    expect(plan.unmapped).toEqual([]);
    expect([fillAt(after, "Training Plan", "A1"), textAt(after, "Training Plan", "A1")]).toEqual(["#F4B6B6", "#000000"]);
    expect(fontAt(after, "Training Plan", "A1").fontFamily).toBe("Rubik");
    expect(planRestyle(file({ Dashboard: { rows: [[swatch()]] } }), { logoLive: false }).unmapped).toEqual(["Dashboard: fill #F4B6B6 at A1"]);
  });

  it("leaves a colour already in the new palette as it is (white cells with worked-out text stay)", () => {
    const plan = planRestyle(file({ Dashboard: { rows: [[cell({ fill: "#FFFFFF", text: "#17382A", font: "Rubik" }), cell({ fill: "#CFE3D6", text: "#0F3220", font: "Rubik" })]] } }), { logoLive: false });
    expect(plan.requests.filter((r) => "updateCells" in r && (r.updateCells as { range: Range }).range.sheetId === 1)).toEqual([]);
  });
});

describe("planRestyle: borders and fonts", () => {
  const side = (style: string, colour?: string) => ({ style, width: style === "SOLID" ? 1 : style === "SOLID_MEDIUM" ? 2 : 3, ...(colour ? { color: api(colour), colorStyle: { rgbColor: api(colour) } } : {}) });

  it("makes every hairline #B5C7BC and the teal outlines #17382A, keeping styles and widths; white stays", () => {
    const borders = [
      { top: side("SOLID", "#000000"), bottom: side("SOLID") },
      { top: side("SOLID", "#BFBFBF"), left: side("SOLID", "#999999") },
      { top: side("SOLID_MEDIUM", "#0F7B83"), bottom: side("SOLID_THICK", "#0F7B83"), right: side("SOLID", "#FFFFFF") },
    ];
    const { plan, after } = restyled(file({ "Food Swaps": { rows: [borders.map((b) => cell({ borders: b }))] } }));
    expect(plan.unmapped).toEqual([]);
    const b = (a1: string) => at(after, "Food Swaps", a1).userEnteredFormat!.borders!;
    const colour = (x: { colorStyle?: { rgbColor?: Rgb }; color?: Rgb } | undefined) => hexOf(x?.colorStyle?.rgbColor ?? x?.color);
    expect([colour(b("A1").top), colour(b("A1").bottom), colour(b("B1").top), colour(b("B1").left)]).toEqual(["#B5C7BC", "#B5C7BC", "#B5C7BC", "#B5C7BC"]);
    expect([b("C1").top!.style, b("C1").top!.width, colour(b("C1").top)]).toEqual(["SOLID_MEDIUM", 2, "#17382A"]);
    expect([b("C1").bottom!.style, b("C1").bottom!.width, colour(b("C1").bottom)]).toEqual(["SOLID_THICK", 3, "#17382A"]);
    expect(colour(b("C1").right)).toBe("#FFFFFF");
    expect(b("A1").top!.color).toBeUndefined();
  });

  it("stops on a border it doesn't map", () => {
    const plan = planRestyle(file({ Logbook: { rows: [[cell({}), cell({ borders: { top: side("DASHED", "#000000") } })]] } }), { logoLive: false });
    expect(plan.unmapped).toEqual(["Logbook: border DASHED #000000 at B1"]);
    expect(plan.requests).toEqual([]);
  });

  it("maps fonts: Oswald headings to Exo 2 bold italic, other Oswald to Rubik bold 2 pt smaller (never under 7), Lexend and Calibri to Rubik", () => {
    const fonts = [
      cell({ font: "Oswald", size: 14, bold: true }),
      cell({ font: "Oswald", size: 13 }),
      cell({ font: "Oswald", size: 8 }),
      cell({ font: "Oswald", size: 12, bold: true }),
      cell({ font: "Calibri", size: 11, bold: true }),
      cell({ font: "Lexend", size: 9, bold: true, italic: true }),
      cell({ size: 11 }),
    ];
    const { plan, after } = restyled(file({ "Training Plan": { rows: [fonts] } }));
    expect(plan.unmapped).toEqual([]);
    const f = (a1: string) => fontAt(after, "Training Plan", a1);
    expect(f("A1")).toEqual({ fontFamily: "Exo 2", fontSize: 14, bold: true, italic: true });
    expect(f("B1")).toEqual({ fontFamily: "Rubik", fontSize: 11, bold: true, italic: undefined });
    expect(f("C1")).toEqual({ fontFamily: "Rubik", fontSize: 7, bold: true, italic: undefined });
    expect(f("D1")).toEqual({ fontFamily: "Rubik", fontSize: 10, bold: true, italic: undefined });
    expect(f("E1")).toEqual({ fontFamily: "Rubik", fontSize: 11, bold: true, italic: undefined });
    expect(f("F1")).toEqual({ fontFamily: "Rubik", fontSize: 9, bold: true, italic: true });
    // No font of its own on a Calibri-default sheet: it shows Calibri, so it gets an explicit Rubik.
    expect(f("G1")).toEqual({ fontFamily: "Rubik", fontSize: 11, bold: undefined, italic: undefined });
  });

  it("leaves cells with no font of their own when the default is already Rubik, and empty unformatted cells always", () => {
    const rows = [[cell({ size: 11 }), cell({ fill: "#FFF4CC" }), {}]];
    const rubik = file({ Supplements: { rows } });
    rubik.properties!.defaultFormat!.textFormat!.fontFamily = "Rubik";
    const plan = planRestyle(rubik, { logoLive: false });
    const after = apply(rubik, plan.requests);
    expect(["A1", "B1", "C1"].map((a) => fontAt(after, "Supplements", a).fontFamily)).toEqual([undefined, undefined, undefined]);
    expect(plan.report.absentFontCells).toBe(2);
    expect(plan.report.defaultFontNote).toBe("default font Rubik: 2 cells with no font of their own already show Rubik");
    const calibri = file({ Supplements: { rows } });
    const dry = planRestyle(calibri, { logoLive: false });
    expect(["A1", "B1", "C1"].map((a) => fontAt(apply(calibri, dry.requests), "Supplements", a).fontFamily)).toEqual(["Rubik", "Rubik", undefined]);
    expect(dry.report.defaultFontNote).toBe("default font Calibri -> Rubik: if Google takes it, 2 cells with no font of their own are left as they are; if not, those 2 get Rubik written");
  });

  it("stops on a font it doesn't map", () => {
    expect(planRestyle(file({ Dashboard: { rows: [[cell({ font: "Arial" })]] } }), { logoLive: false }).unmapped).toEqual(["Dashboard: font Arial at A1"]);
  });

  it("reports the default font, and never puts the default-font write among the requests (restyleSheet sends it first)", () => {
    const plan = planRestyle(file(), { logoLive: false });
    expect(plan.report.defaultFont).toEqual({ from: "Calibri", to: "Rubik", count: 1 });
    expect(plan.requests.some((r) => "updateSpreadsheetProperties" in r)).toBe(false);
    expect(DEFAULT_FONT_REQUEST).toEqual({ updateSpreadsheetProperties: { properties: { defaultFormat: { textFormat: { fontFamily: "Rubik" } } }, fields: "defaultFormat.textFormat.fontFamily" } });
    expect(plan.batches.flat()).toEqual(plan.requests);
  });

  it("packs groups into batches by cell count without ever splitting a group", () => {
    const cells = (n: number): SheetsRequest => ({ updateCells: { rows: [{ values: Array.from({ length: n }, () => ({})) }] } });
    const [a, b, c, d] = [cells(3), cells(3), cells(2), { updateSheetProperties: {} }];
    expect(restyleBatches([[a, b], [c], [d]], 4)).toEqual([[a, b], [c, d]]);
  });

  it("is idempotent whether the default-font write takes or not", () => {
    const rows = [[cell({ size: 11 }), cell({ fill: "#DFE7EA", text: "#000000" }), cell({ font: "Lexend", size: 9 })]];
    // Taken: the default is Rubik before the cells are planned.
    const taken = apply(file({ Logbook: { rows } }), [DEFAULT_FONT_REQUEST]);
    const first = restyled(taken);
    expect(fontAt(first.after, "Logbook", "A1").fontFamily).toBeUndefined();
    expect(planRestyle(first.after, { logoLive: false }).requests).toEqual([]);
    // Refused: the default stays Calibri, the cells get an explicit Rubik.
    const refused = restyled(file({ Logbook: { rows } }));
    expect(["A1", "B1", "C1"].map((a) => fontAt(refused.after, "Logbook", a).fontFamily)).toEqual(["Rubik", "Rubik", "Rubik"]);
    expect(planRestyle(refused.after, { logoLive: false }).requests).toEqual([]);
  });
});

describe("planRestyle: rich-text runs on Oswald cells", () => {
  it("maps a run's own size, bold or italic on an Oswald cell through the keys it has, or stops", () => {
    // Oswald 10 cell with a 12 pt run: today Oswald 12 not bold, so Rubik bold 10; the cell becomes Rubik bold 8.
    const sized = cell({ font: "Oswald", size: 10, runs: [{ startIndex: 0, format: {} }, { startIndex: 5, format: { fontSize: 12 } }] });
    const { plan, after } = restyled(file({ Dashboard: { rows: [[sized]] } }));
    expect(plan.unmapped).toEqual([]);
    expect(at(after, "Dashboard", "A1").textFormatRuns).toEqual([{ startIndex: 0, format: {} }, { startIndex: 5, format: { fontSize: 10 } }]);
    expect(planRestyle(after, { logoLive: false }).requests).toEqual([]);
    // Oswald 14 not bold with a bold run: the run is a heading today (Exo 2) but the cell becomes Rubik.
    const boldRun = cell({ font: "Oswald", size: 14, runs: [{ startIndex: 5, format: { bold: true } }] });
    expect(planRestyle(file({ Dashboard: { rows: [[boldRun]] } }), { logoLive: false }).unmapped).toEqual(["Dashboard: run font Oswald 14 bold would need fontFamily, fontSize, italic added to the run at A1"]);
    // An Oswald heading with a not-bold run: the run is Rubik today, the cell Exo 2.
    const notBold = cell({ font: "Oswald", size: 18, bold: true, runs: [{ startIndex: 5, format: { bold: false } }] });
    expect(planRestyle(file({ Dashboard: { rows: [[notBold]] } }), { logoLive: false }).unmapped).toEqual(["Dashboard: run font Oswald 18 would need fontFamily, fontSize, italic added to the run at A1"]);
  });

  it("lists every distinct run format, plain ones and bold, underline or size-only ones included", () => {
    const c = cell({ font: "Calibri", size: 11, runs: [{ startIndex: 0, format: {} }, { startIndex: 2, format: { bold: true } }, { startIndex: 4, format: { underline: true } }, { startIndex: 6, format: { fontSize: 9 } }] });
    const runs = planRestyle(file({ Supplements: { rows: [[c]] } }), { logoLive: false }).report.tabs.find((t) => t.tab === "Supplements")!.runs;
    expect(runs.map((r) => `${r.from} -> ${r.to}`).sort()).toEqual(["9 on no fill -> unchanged", "bold on no fill -> unchanged", "plain on no fill -> unchanged", "underline on no fill -> unchanged"]);
  });
});

describe("planRestyle: a re-run after a part-way failure", () => {
  it("keeps each run write in the batch of its cell's chunk, so a re-run plans the same runs", () => {
    const teal = { foregroundColor: api("#0F7B83"), foregroundColorStyle: { rgbColor: api("#0F7B83") } };
    const rows = [
      [cell({ fill: "#F2F5F6", text: "#000000", runs: [{ startIndex: 0, format: {} }, { startIndex: 3, format: teal }] })],
      ...Array.from({ length: 250 }, () => [cell({ fill: "#FFF4CC", text: "#000000" })]),
      [cell({ fill: "#E5F2F3", text: "#000000", runs: [{ startIndex: 0, format: {} }, { startIndex: 3, format: { foregroundColor: api("#E5F2F3"), foregroundColorStyle: { rgbColor: api("#E5F2F3") } } }] })],
    ];
    const read = file({ "Food Swaps": { rows } });
    const plan = planRestyle(read, { logoLive: false, batchCells: 1 });
    for (const batch of plan.batches) {
      const runCells = batch.filter((r) => (r.updateCells as { fields?: string } | undefined)?.fields === "textFormatRuns").map((r) => (r.updateCells as { range: Range }).range.startRowIndex);
      for (const row of runCells) expect(batch.some((r) => { const u = r.updateCells as { range: Range; fields: string } | undefined; return u && u.fields !== "textFormatRuns" && u.range.startRowIndex! <= row! && u.range.endRowIndex! > row!; })).toBe(true);
    }
    // Stop after the first batch, then plan again and finish: the same file as one full run.
    const partial = apply(read, plan.batches[0]);
    const rerun = planRestyle(partial, { logoLive: false });
    expect(rerun.unmapped).toEqual([]);
    expect(apply(partial, rerun.requests)).toEqual(apply(read, plan.requests));
  });
});

describe("planRestyle: rich-text runs", () => {
  const LINK_BLUE = api("#1155CC");

  it("leaves a linked run's link styling as it is and adds no key to any run", () => {
    const linked = { startIndex: 0, format: { link: { uri: "https://example.com" }, underline: true, foregroundColor: LINK_BLUE, foregroundColorStyle: { rgbColor: LINK_BLUE } } };
    const coloured = { startIndex: 5, format: { foregroundColor: api("#0F7B83"), foregroundColorStyle: { rgbColor: api("#0F7B83") }, bold: true } };
    const plain = { startIndex: 9, format: {} };
    const c = cell({ text: "#000000", font: "Calibri", size: 11, runs: [linked, coloured, plain] });
    const { plan, after } = restyled(file({ Supplements: { rows: [[c]] } }));
    expect(plan.unmapped).toEqual([]);
    const runs = at(after, "Supplements", "A1").textFormatRuns!;
    expect(runs[0]).toEqual(linked);
    expect(runs.map((r) => r.startIndex)).toEqual([0, 5, 9]);
    expect(runs.map((r) => Object.keys(r.format ?? {}).sort())).toEqual([linked, coloured, plain].map((r) => Object.keys(r.format).sort()));
    expect(hexOf(runs[1].format!.foregroundColorStyle!.rgbColor)).toBe("#17382A");
    expect(hexOf(runs[1].format!.foregroundColor)).toBe("#17382A");
    expect(runs[1].format!.bold).toBe(true);
  });

  it("maps a run's own font, and stops when the new font would need a key the run lacks", () => {
    const lexend = cell({ font: "Calibri", size: 11, runs: [{ startIndex: 0, format: { fontFamily: "Lexend" } }] });
    const { after } = restyled(file({ Dashboard: { rows: [[lexend]] } }));
    expect(at(after, "Dashboard", "A1").textFormatRuns).toEqual([{ startIndex: 0, format: { fontFamily: "Rubik" } }]);
    // Oswald 14 bold on a plain cell: Exo 2 needs italic, which the run doesn't have.
    const oswald = cell({ font: "Calibri", size: 11, runs: [{ startIndex: 0, format: { fontFamily: "Oswald", fontSize: 14, bold: true } }] });
    const plan = planRestyle(file({ Dashboard: { rows: [[oswald]] } }), { logoLive: false });
    expect(plan.unmapped).toEqual(["Dashboard: run font Oswald 14 bold would need italic added to the run at A1"]);
  });
});

describe("planRestyle: rules, tabs, words, charts", () => {
  const rule = (bg: string | undefined, fg: string | undefined, bold = true) => ({
    ranges: [{ sheetId: 3, startRowIndex: 10, endRowIndex: 20, startColumnIndex: 1, endColumnIndex: 2 }],
    booleanRule: {
      condition: { type: "NUMBER_EQ", values: [{ userEnteredValue: "High" }] },
      format: {
        ...(bg ? { backgroundColor: api(bg), backgroundColorStyle: { rgbColor: api(bg) } } : {}),
        textFormat: { fontFamily: "Lexend", bold, ...(fg ? { foregroundColor: api(fg), foregroundColorStyle: { rgbColor: api(fg) } } : {}) },
      },
    },
  });

  it("maps the conditional colours (High, Low, Refeed, the today row), keeps them bold, and leaves white on white", () => {
    const rules = [rule("#0F7B83", "#FFFFFF"), rule("#D7EEE9", "#0B4F54"), rule("#FCE8C4", undefined), rule("#FFFFFF", "#FFFFFF", false)];
    const { plan, after } = restyled(file({ "High Day": { extra: { conditionalFormats: rules } } }));
    expect(plan.unmapped).toEqual([]);
    const got = after.sheets!.find((s) => s.properties.title === "High Day")!.conditionalFormats!.map((r) => {
      const f = r.booleanRule!.format!;
      return [hexOf(f.backgroundColorStyle?.rgbColor ?? f.backgroundColor), hexOf(f.textFormat?.foregroundColorStyle?.rgbColor ?? f.textFormat?.foregroundColor), f.textFormat?.bold];
    });
    expect(got).toEqual([["#17382A", "#F1F3EE", true], ["#CFE3D6", "#0F3220", true], ["#FCEFD2", "#5C4300", true], ["#FFFFFF", "#FFFFFF", false]]);
    expect(plan.requests.filter((r) => "updateConditionalFormatRule" in r)).toHaveLength(3);
    const sent = plan.requests.find((r) => "updateConditionalFormatRule" in r)!.updateConditionalFormatRule as { index: number; rule: { ranges: unknown; booleanRule: { condition: unknown } } };
    expect(sent.index).toBe(0);
    expect(sent.rule.ranges).toEqual(rules[0].ranges);
    expect(sent.rule.booleanRule.condition).toEqual({ type: "NUMBER_EQ", values: [{ userEnteredValue: "=\"High\"" }] });
  });

  it("sends back only what Google takes in a conditional format: no font, no borders (as read from an Excel original)", () => {
    const border = { style: "SOLID", width: 1, color: api("#000000"), colorStyle: { rgbColor: api("#000000") } };
    const r = rule("#0F7B83", "#FFFFFF");
    r.booleanRule.format = { ...r.booleanRule.format, borders: { top: border, bottom: border, left: border, right: border }, textFormat: { ...r.booleanRule.format.textFormat, italic: true, strikethrough: false, fontSize: 10 } } as never;
    const { plan } = restyled(file({ "High Day": { extra: { conditionalFormats: [r, rule("#FCE8C4", undefined, false)] } } }));
    const sent = plan.requests.filter((q) => "updateConditionalFormatRule" in q).map((q) => (q.updateConditionalFormatRule as { rule: { booleanRule: { format: Record<string, Record<string, unknown>> } } }).rule.booleanRule.format);
    expect(sent).toHaveLength(2);
    expect(Object.keys(sent[0]).sort()).toEqual(["backgroundColorStyle", "textFormat"]);
    expect(Object.keys(sent[0].textFormat).sort()).toEqual(["bold", "foregroundColorStyle", "italic", "strikethrough"]);
    expect(sent[0].textFormat).toMatchObject({ bold: true, italic: true, strikethrough: false });
    // A fill-only rule gets the row's text colour; its font is still dropped.
    expect(Object.keys(sent[1].textFormat).sort()).toEqual(["bold", "foregroundColorStyle"]);
  });

  it("writes a number condition's word as a formula (the rotation tags' NUMBER_EQ \"High\"), and leaves numbers and other conditions as read", () => {
    const tag = rule("#FCE8C4", undefined);
    tag.booleanRule.condition = { type: "NUMBER_EQ", values: [{ userEnteredValue: "High" }] } as never;
    const { plan } = restyled(file({ "Low Day": { extra: { conditionalFormats: [tag] } } }));
    const sent = plan.requests.find((q) => "updateConditionalFormatRule" in q)!.updateConditionalFormatRule as { rule: { booleanRule: { condition: unknown } } };
    expect(sent.rule.booleanRule.condition).toEqual({ type: "NUMBER_EQ", values: [{ userEnteredValue: '="High"' }] });
    expect(conditionWritable({ type: "NUMBER_EQ", values: [{ userEnteredValue: 'Say "hi"' }] })).toEqual({ type: "NUMBER_EQ", values: [{ userEnteredValue: '="Say ""hi"""' }] });
    expect(conditionWritable({ type: "NUMBER_BETWEEN", values: [{ userEnteredValue: "1" }, { userEnteredValue: " 2.5 " }] })).toEqual({ type: "NUMBER_BETWEEN", values: [{ userEnteredValue: "1" }, { userEnteredValue: " 2.5 " }] });
    expect(conditionWritable({ type: "NUMBER_LESS", values: [{ userEnteredValue: "=$C$3" }] })).toEqual({ type: "NUMBER_LESS", values: [{ userEnteredValue: "=$C$3" }] });
    for (const asRead of ["50%", "1,000", "1/2/2024", "$5", "TRUE", "false", " ", ""]) {
      const c = { type: "NUMBER_GREATER", values: [{ userEnteredValue: asRead }] };
      expect(conditionWritable(c)).toEqual(c);
    }
    const formula = { type: "CUSTOM_FORMULA", values: [{ userEnteredValue: "=$C$3<1" }] };
    expect(conditionWritable(formula)).toBe(formula);
    expect(conditionWritable(undefined)).toBeUndefined();
  });

  it("stops on an underlined conditional format, which Google cannot take back with its underline", () => {
    const r = rule("#0F7B83", "#FFFFFF");
    r.booleanRule.format = { ...r.booleanRule.format, textFormat: { ...r.booleanRule.format.textFormat, underline: true } } as never;
    const plan = planRestyle(file({ "High Day": { extra: { conditionalFormats: [r] } } }), { logoLive: false });
    expect(plan.unmapped.some((u) => u.startsWith("High Day: an underlined conditional format"))).toBe(true);
    const off = rule("#0F7B83", "#FFFFFF");
    off.booleanRule.format = { ...off.booleanRule.format, textFormat: { ...off.booleanRule.format.textFormat, underline: false } } as never;
    const { plan: p2 } = restyled(file({ "High Day": { extra: { conditionalFormats: [off] } } }));
    expect(p2.unmapped).toEqual([]);
    const sent = p2.requests.find((q) => "updateConditionalFormatRule" in q)!.updateConditionalFormatRule as { rule: { booleanRule: { format: { textFormat: Record<string, unknown> } } } };
    expect(sent.rule.booleanRule.format.textFormat).not.toHaveProperty("underline");
    // An underlined rule that is not rewritten (no colour, or colours already new) is left as it is.
    const plain = { ranges: r.ranges, booleanRule: { condition: r.booleanRule.condition, format: { textFormat: { underline: true } } } };
    const kept = { ranges: r.ranges, booleanRule: { condition: r.booleanRule.condition, format: { backgroundColorStyle: { rgbColor: api("#17382A") }, textFormat: { underline: true, foregroundColorStyle: { rgbColor: api("#F1F3EE") } } } } };
    const p3 = planRestyle(file({ "High Day": { extra: { conditionalFormats: [plain, kept] } } }), { logoLive: false });
    expect(p3.unmapped).toEqual([]);
    expect(p3.requests.filter((q) => "updateConditionalFormatRule" in q)).toHaveLength(0);
  });

  it("makes the nine tab colours #17382A and leaves the coach's tabs alone, whatever they hold", () => {
    const { plan, after } = restyled(file());
    expect(plan.unmapped).toEqual([]);
    for (const title of CLIENT_TABS) expect(hexOf(after.sheets!.find((s) => s.properties.title === title)!.properties.tabColorStyle!.rgbColor)).toBe("#17382A");
    expect(JSON.stringify(plan.requests)).not.toContain('"sheetId":99');
    expect(after.sheets!.find((s) => s.properties.title === "Coaching")).toEqual(file().sheets!.find((s) => s.properties.title === "Coaching"));
  });

  it("says 'shaded' for 'yellow' in protection descriptions, and touches no other description", () => {
    const protectedRanges = [{ protectedRangeId: 11, description: "Client tab: only the yellow cells are editable (set by the app)" }, { protectedRangeId: 12, description: "Coach only" }];
    const { plan, after } = restyled(file({ "Daily Tracker": { extra: { protectedRanges } } }));
    expect(plan.requests.filter((r) => "updateProtectedRange" in r)).toEqual([{ updateProtectedRange: { protectedRange: { protectedRangeId: 11, description: "Client tab: only the shaded cells are editable (set by the app)" }, fields: "description" } }]);
    expect(after.sheets!.find((s) => s.properties.title === "Daily Tracker")!.protectedRanges!.map((p) => p.description)).toEqual(["Client tab: only the shaded cells are editable (set by the app)", "Coach only"]);
    expect(plan.report.protectedRanges).toEqual(["Daily Tracker rule 1"]);
  });

  it("sends a reworded rule's open ranges back as read, since Google empties them under a description-only mask", () => {
    const open = [{ sheetId: 2, startRowIndex: 5, endRowIndex: 420, startColumnIndex: 2, endColumnIndex: 4 }, { sheetId: 2, startRowIndex: 5, endRowIndex: 420, startColumnIndex: 6, endColumnIndex: 7 }];
    const protectedRanges = [{ protectedRangeId: 11, range: { sheetId: 2 }, description: "only the yellow cells", unprotectedRanges: open, editors: { users: ["coach@example.com"] } }];
    const { plan, after } = restyled(file({ "Daily Tracker": { extra: { protectedRanges } } }));
    // Only the id, the description and the open ranges: never the rule's range or named range.
    expect(plan.requests.filter((r) => "updateProtectedRange" in r)).toEqual([{ updateProtectedRange: { protectedRange: { protectedRangeId: 11, description: "only the shaded cells", unprotectedRanges: open }, fields: "description,unprotectedRanges" } }]);
    expect(after.sheets!.find((s) => s.properties.title === "Daily Tracker")!.protectedRanges![0].unprotectedRanges).toEqual(open);
  });

  it("finds the two YELLOW lines by their text and says 'shaded cells'; other mentions of yellow stay", () => {
    const tracker = [[cell({ value: "DAILY TRACKER" })], [cell({ value: "Client fills the YELLOW cells: fasted bodyweight, steps" })]];
    const logbook = [[cell({})], [cell({})], [cell({}), cell({ value: "Exercises come from the plan; log sets in the YELLOW cells; the rest is locked" })]];
    const swaps = [[cell({ value: "Corn tortillas (yellow label)" })]];
    const { plan, after } = restyled(file({ "Daily Tracker": { rows: tracker }, Logbook: { rows: logbook }, "Food Swaps": { rows: swaps } }));
    expect(at(after, "Daily Tracker", "A2").userEnteredValue).toEqual({ stringValue: "Client fills the shaded cells: fasted bodyweight, steps" });
    expect(at(after, "Logbook", "B3").userEnteredValue).toEqual({ stringValue: "Exercises come from the plan; log sets in the shaded cells; the rest is locked" });
    expect(at(after, "Food Swaps", "A1").userEnteredValue).toEqual({ stringValue: "Corn tortillas (yellow label)" });
    expect(plan.report.words).toEqual(["Daily Tracker!A2", "Logbook!B3"]);
    expect(plan.report.otherYellow).toEqual(["Food Swaps!A1"]);
  });

  it("colours a chart's series #17382A and sends the rest of the spec as read; lists other chart colours without stopping", () => {
    const spec = { title: "Bodyweight", backgroundColor: api("#FFFFFF"), basicChart: { chartType: "LINE", series: [{ series: { sourceRange: {} }, color: api("#4285F4"), colorStyle: { rgbColor: api("#4285F4") } }], domains: [] } };
    const { plan, after } = restyled(file({ Dashboard: { extra: { charts: [{ chartId: 7, spec }] } } }));
    expect(plan.unmapped).toEqual([]);
    const sent = plan.requests.find((r) => "updateChartSpec" in r)!.updateChartSpec as { chartId: number; spec: typeof spec };
    expect(sent.chartId).toBe(7);
    expect({ ...sent.spec, basicChart: { ...sent.spec.basicChart, series: [] } }).toEqual({ ...spec, basicChart: { ...spec.basicChart, series: [] } });
    const series = after.sheets![0].charts![0].spec!.basicChart!.series![0];
    expect(hexOf(series.colorStyle!.rgbColor)).toBe("#17382A");
    expect(series.color).toBeUndefined();
    expect(plan.report.tabs[0].charts).toContainEqual({ from: "chart 7 spec.backgroundColor #FFFFFF", to: "listed, left as it is", count: 1 });
  });

  it("leaves the template's chart stub with no series as it is, and stops on a chart with no basic spec", () => {
    const stub = { chartId: 8, spec: { basicChart: { chartType: "LINE", domains: [] } } };
    expect(planRestyle(file({ Dashboard: { extra: { charts: [stub] } } }), { logoLive: false }).requests.some((r) => "updateChartSpec" in r)).toBe(false);
    const pie = { chartId: 9, spec: { pieChart: {} } };
    expect(planRestyle(file({ Dashboard: { extra: { charts: [pie] } } }), { logoLive: false }).unmapped).toEqual(["Dashboard: a chart that is not a line, bar, column or area chart at chart 9"]);
  });

  it("maps banding colours by the fill table and stops on one it doesn't know", () => {
    const band = (first: string) => ({ bandedRangeId: 5, rowProperties: { headerColor: api("#DFE7EA"), headerColorStyle: { rgbColor: api("#DFE7EA") }, firstBandColor: api(first), firstBandColorStyle: { rgbColor: api(first) }, secondBandColor: api("#F2F5F6") } });
    const { plan, after } = restyled(file({ "Food Swaps": { extra: { bandedRanges: [band("#FFFFFF")] } } }));
    expect(plan.unmapped).toEqual([]);
    const props = after.sheets!.find((s) => s.properties.title === "Food Swaps")!.bandedRanges![0].rowProperties as Record<string, { rgbColor: Rgb }>;
    expect([hexOf(props.headerColorStyle.rgbColor), hexOf(props.firstBandColorStyle.rgbColor), hexOf(props.secondBandColorStyle.rgbColor)]).toEqual(["#DCE6DF", "#FFFFFF", "#FFFFFF"]);
    expect(planRestyle(file({ "Food Swaps": { extra: { bandedRanges: [band("#ABCDEF")] } } }), { logoLive: false }).unmapped).toEqual(["Food Swaps: banding colour #ABCDEF at banded range 5"]);
  });
});

describe("planRestyle: the change highlight and the coach's old hand highlight", () => {
  const rule = (bg: string, fg: string) => ({
    ranges: [{ sheetId: 3, startRowIndex: 10, endRowIndex: 20, startColumnIndex: 1, endColumnIndex: 2 }],
    booleanRule: { condition: { type: "NUMBER_EQ", values: [{ userEnteredValue: "High" }] }, format: { backgroundColorStyle: { rgbColor: api(bg) }, textFormat: { bold: true, foregroundColorStyle: { rgbColor: api(fg) } } } },
  });
  const appRule = () => ({
    ranges: [{ sheetId: 3, startRowIndex: 20, endRowIndex: 23, startColumnIndex: 2, endColumnIndex: 5 }],
    booleanRule: { condition: { type: "CUSTOM_FORMULA", values: [{ userEnteredValue: HIGHLIGHT_MARKER }] }, format: { backgroundColor: api(HIGHLIGHT_FILL) } },
  });
  const sentIndexes = (requests: readonly SheetsRequest[]) => requests.filter((r) => "updateConditionalFormatRule" in r).map((r) => (r.updateConditionalFormatRule as { index: number }).index);
  const rulesAfter = (read: RestyleRead) => read.sheets!.find((s) => s.properties.title === "High Day")!.conditionalFormats!;

  it("leaves the app's rule exactly as it is, last or in the middle, and recolours the others at their own indexes", () => {
    for (const [rules, indexes] of [
      [[rule("#0F7B83", "#FFFFFF"), rule("#D7EEE9", "#0B4F54"), appRule()], [0, 1]],
      [[rule("#0F7B83", "#FFFFFF"), appRule(), rule("#D7EEE9", "#0B4F54")], [0, 2]],
    ] as const) {
      const { plan, after } = restyled(file({ "High Day": { extra: { conditionalFormats: [...rules] } } }));
      expect(plan.unmapped).toEqual([]);
      expect(sentIndexes(plan.requests)).toEqual(indexes);
      const app = rules.findIndex((r) => r.booleanRule.condition.type === "CUSTOM_FORMULA");
      expect(rulesAfter(after)[app]).toEqual(appRule());
      const fills = rulesAfter(after).filter((_, i) => i !== app).map((r) => hexOf(r.booleanRule!.format!.backgroundColorStyle?.rgbColor));
      expect(fills).toEqual(["#17382A", "#CFE3D6"]);
      expect(plan.report.tabs.find((t) => t.tab === "High Day")!.conditional).toContainEqual({ from: "change highlight", to: "unchanged", count: 1 });
      const second = planRestyle(after, { logoLive: false });
      expect(second.requests).toEqual([]);
    }
  });

  it("still stops on a rule of someone else's with the highlight's fill", () => {
    const other = { ...appRule(), booleanRule: { ...appRule().booleanRule, condition: { type: "CUSTOM_FORMULA", values: [{ userEnteredValue: "=TRUE" }] } } };
    const plan = planRestyle(file({ "High Day": { extra: { conditionalFormats: [other] } } }), { logoLive: false });
    expect(plan.unmapped).toEqual([`High Day: conditional fill ${HIGHLIGHT_FILL} at conditional format 1`]);
    expect(plan.requests).toEqual([]);
  });

  /** A day tab's grid down to row 33 with the given cells (zero-based row and column). */
  const grid = (cells: [number, number, RestyleCell][]): RestyleCell[][] => {
    const rows: RestyleCell[][] = Array.from({ length: 33 }, () => Array.from({ length: 6 }, () => ({})));
    rows[0][0] = cell({ fill: "#FFF4CC", text: "#000000", font: "Lexend", size: 11 });
    for (const [r, c, v] of cells) rows[r][c] = v;
    return rows;
  };
  const green = (text = "#000000") => cell({ fill: "#D9EAD3", text, font: "Lexend", size: 11 });

  it("makes the old hand green on a day tab's food rows (C:E) paper, its text by the usual rules, and a second plan has nothing", () => {
    // Rows 21 (meal 1's first slot), 28 (its last) and 32 (meal 2's first), C to E.
    const rows = grid([[20, 2, green()], [20, 3, green()], [20, 4, green("#808080")], [27, 2, green()], [31, 3, green()]]);
    const { plan, after } = restyled(file({ "High Day": { rows }, "Refeed Day": { rows } }));
    expect(plan.unmapped).toEqual([]);
    for (const title of ["High Day", "Refeed Day"]) {
      for (const a of ["C21", "D21", "E21", "C28", "D32"]) expect(fillAt(after, title, a)).toBe("#F1F3EE");
      for (const a of ["C21", "D21", "C28", "D32"]) expect(textAt(after, title, a)).toBe("#0C0F0D");
      expect(textAt(after, title, "E21")).toBe("#5E7166");
      expect(plan.report.tabs.find((t) => t.tab === title)!.fills).toContainEqual({ from: "#D9EAD3 (old hand highlight)", to: "#F1F3EE", count: 5 });
    }
    const second = planRestyle(after, { logoLive: false });
    expect(second.unmapped).toEqual([]);
    expect(second.requests).toEqual([]);
  });

  it("takes a green read one step off (Google's rounding) as the hand green, and hidden text on it stays hidden", () => {
    const off = cell({ fill: "#D8EAD3", text: "#D8EAD3", font: "Lexend", size: 11 });
    const { plan, after } = restyled(file({ "High Day": { rows: grid([[20, 2, off]]) } }));
    expect(plan.unmapped).toEqual([]);
    expect([fillAt(after, "High Day", "C21"), textAt(after, "High Day", "C21")]).toEqual(["#F1F3EE", "#F1F3EE"]);
  });

  it("stops on the green anywhere else: column F, a row between meals, another tab", () => {
    const stops = (title: string, r: number, c: number) => planRestyle(file({ [title]: { rows: grid([[r, c, green()]]) } }), { logoLive: false });
    expect(stops("Low Day", 20, 5).unmapped).toEqual(["Low Day: fill #D9EAD3 at F21"]);
    expect(stops("Low Day", 20, 1).unmapped).toEqual(["Low Day: fill #D9EAD3 at B21"]);
    expect(stops("Low Day", 28, 2).unmapped).toEqual(["Low Day: fill #D9EAD3 at C29"]);
    expect(stops("Low Day", 19, 3).unmapped).toEqual(["Low Day: fill #D9EAD3 at D20"]);
    expect(stops("Dashboard", 20, 2).unmapped).toEqual(["Dashboard: fill #D9EAD3 at C21"]);
    expect(stops("Low Day", 20, 5).requests).toEqual([]);
  });
});

describe("planRestyle: stopping, masks and idempotence", () => {
  /** A Dashboard shaped like the template's row 1 (title merged over A1:J1), with a mix of cells below. */
  const dashboard = (): { rows: RestyleCell[][]; extra: Partial<RestyleSheet> } => ({
    rows: [
      [cell({ value: "COACHING DASHBOARD", fill: "#23272E", text: "#FFFFFF", font: "Oswald", size: 18, bold: true }), ...Array.from({ length: 9 }, () => ({}))],
      [cell({ fill: "#DFE7EA", text: "#000000", font: "Oswald", size: 10 }), cell({ text: "#808080", font: "Lexend", size: 8 }), cell({ link: "https://example.com", text: "#000000", font: "Calibri", size: 11 })],
      [cell({ fill: "#FFF4CC", text: "#000000", font: "Lexend", size: 11, borders: { bottom: { style: "SOLID", width: 1, color: {}, colorStyle: { rgbColor: {} } } } }), {}, cell({ fill: "#E5F2F3", text: "#E5F2F3", font: "Lexend", size: 8 })],
    ],
    extra: { merges: [{ sheetId: 1, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: 10 }] },
  });

  it("stops on an unmapped colour: no requests, and the tab and cell are named", () => {
    const rows = dashboard().rows;
    rows[2][1] = cell({ fill: "#123456" });
    const plan = planRestyle(file({ Dashboard: { rows, extra: dashboard().extra } }), { logoLive: true });
    expect(plan.unmapped).toEqual(["Dashboard: fill #123456 at B3"]);
    expect(plan.requests).toEqual([]);
    expect(plan.logo).toBe("skipped");
  });

  it("stops when a client tab is missing", () => {
    const read = file();
    read.sheets = read.sheets!.filter((s) => s.properties.title !== "Supplements");
    expect(planRestyle(read, { logoLive: false }).unmapped).toEqual(['the file has no "Supplements" tab']);
  });

  it("writes only the allowed fields, never values (bar the two lines and the logo) or the whole format", () => {
    const tracker = [[cell({ value: "Client fills the YELLOW cells: steps" })]];
    const plan = planRestyle(file({ Dashboard: dashboard(), "Daily Tracker": { rows: tracker } }), { logoLive: true });
    const allowed = new Set<string>([...CELL_FORMAT_FIELDS, "textFormatRuns"]);
    const valueWrites: string[] = [];
    for (const r of plan.requests) {
      if (!("updateCells" in r)) continue;
      const u = r.updateCells as { range: Range; fields: string };
      const fields = u.fields.split(",");
      expect(fields).not.toContain("userEnteredFormat");
      expect(fields).not.toContain("userEnteredFormat.textFormat");
      if (fields.includes("userEnteredValue")) valueWrites.push(`${u.range.sheetId}:${u.range.startRowIndex}:${u.range.startColumnIndex}`);
      else for (const f of fields) expect(allowed.has(f)).toBe(true);
    }
    // The logo bar's D1 then A1 on the Dashboard, then the Daily Tracker's line.
    expect(valueWrites).toEqual(["1:0:3", "1:0:0", "2:0:0"]);
  });

  it("keeps a cell's link and absent fill when its neighbours are rewritten", () => {
    const { after } = restyled(file({ Dashboard: dashboard() }));
    expect(at(after, "Dashboard", "C2").userEnteredFormat!.textFormat!.link).toEqual({ uri: "https://example.com" });
    expect(at(after, "Dashboard", "C2").userEnteredFormat!.backgroundColorStyle).toBeUndefined();
    expect(at(after, "Dashboard", "B3")).toEqual({});
  });

  it("is idempotent: a second plan of the restyled file has no requests (logo built, then present)", () => {
    const read = file({
      Dashboard: dashboard(),
      "High Day": { extra: { conditionalFormats: [{ booleanRule: { format: { backgroundColor: api("#FCE8C4"), backgroundColorStyle: { rgbColor: api("#FCE8C4") } } } }] } },
      "Daily Tracker": { rows: [[cell({ value: "Client fills the YELLOW cells: steps" })], [cell({ fill: "#D7EEE9", text: "#1F4E78", runs: [{ startIndex: 0, format: { fontFamily: "Lexend", foregroundColorStyle: { rgbColor: api("#000000") } } }] })]], extra: { protectedRanges: [{ protectedRangeId: 3, description: "Yellow cells only" }] } },
      "Training Plan": { rows: [[cell({ fill: "#F7EDA6", text: "#000000", font: "Oswald", size: 13, bold: true }), cell({ fill: "#FFFFFF", text: "#FFFFFF" })]] },
    });
    const first = restyled(read, true);
    expect(first.plan.unmapped).toEqual([]);
    expect(first.plan.logo).toBe("built");
    const second = planRestyle(first.after, { logoLive: true });
    expect(second.unmapped).toEqual([]);
    expect(second.requests).toEqual([]);
    expect(second.logo).toBe("present");
    expect(planRestyle(first.after, { logoLive: false }).logo).toBe("present");
  });
});

describe("planRestyle: the logo bar", () => {
  const row1 = () => [cell({ value: "COACHING DASHBOARD", fill: "#23272E", text: "#FFFFFF", font: "Oswald", size: 18, bold: true })];
  const merged = { merges: [{ sheetId: 1, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: 10 }] };

  it("builds it when the PNG is live: A1:J1 unmerged, A1:C1 and D1:J1 merged, row 1 56 px, the image in A1 and the title in D1", () => {
    const { plan, after } = restyled(file({ Dashboard: { rows: [row1()], extra: merged } }), true);
    expect(plan.logo).toBe("built");
    const d = after.sheets![0];
    expect(d.merges!.map((m) => [m.startColumnIndex, m.endColumnIndex])).toEqual([[0, 3], [3, 10]]);
    expect(d.data![0].rowMetadata![0].pixelSize).toBe(56);
    expect(at(after, "Dashboard", "A1").userEnteredValue).toEqual({ formulaValue: LOGO_FORMULA });
    expect(LOGO_FORMULA).toBe(`=IMAGE("${LOGO_URL}", 1)`);
    expect(fillAt(after, "Dashboard", "A1")).toBe("#0C0F0D");
    expect(at(after, "Dashboard", "A1").userEnteredFormat).toMatchObject({ horizontalAlignment: "LEFT", verticalAlignment: "MIDDLE" });
    expect(at(after, "Dashboard", "D1").userEnteredValue).toEqual({ stringValue: "COACHING DASHBOARD" });
    expect([fillAt(after, "Dashboard", "D1"), textAt(after, "Dashboard", "D1")]).toEqual(["#0C0F0D", "#F1F3EE"]);
    expect(fontAt(after, "Dashboard", "D1")).toEqual({ fontFamily: "Exo 2", fontSize: 18, bold: true, italic: true });
    expect(at(after, "Dashboard", "D1").userEnteredFormat).toMatchObject({ horizontalAlignment: "RIGHT", verticalAlignment: "MIDDLE" });
  });

  it("skips it when the PNG isn't live, restyling everything else", () => {
    const { plan, after } = restyled(file({ Dashboard: { rows: [row1()], extra: merged } }), false);
    expect(plan.logo).toBe("skipped");
    expect(plan.requests.some((r) => "mergeCells" in r || "unmergeCells" in r)).toBe(false);
    expect([fillAt(after, "Dashboard", "A1"), textAt(after, "Dashboard", "A1")]).toEqual(["#0C0F0D", "#F1F3EE"]);
  });

  const split = { merges: [{ sheetId: 1, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: 3 }, { sheetId: 1, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 3, endColumnIndex: 10 }] };
  const formula: RestyleCell = { userEnteredValue: { formulaValue: LOGO_FORMULA } };
  const title = () => cell({ value: "COACHING DASHBOARD" });

  it("reports it present only when A1 holds the formula and D1 the title, and builds nothing then", () => {
    const plan = planRestyle(file({ Dashboard: { rows: [[formula, {}, {}, title()]], extra: split } }), { logoLive: true });
    expect(plan.logo).toBe("present");
    expect(plan.requests.some((r) => "mergeCells" in r)).toBe(false);
  });

  it("finishes a bar part-built (merges done, D1 not yet written) without merging again, D1 before A1", () => {
    const { plan, after } = restyled(file({ Dashboard: { rows: [[formula]], extra: split } }), true);
    expect(plan.logo).toBe("built");
    expect(plan.requests.some((r) => "mergeCells" in r || "unmergeCells" in r)).toBe(false);
    expect(at(after, "Dashboard", "D1").userEnteredValue).toEqual({ stringValue: "COACHING DASHBOARD" });
    expect(planRestyle(after, { logoLive: true }).logo).toBe("present");
  });

  it("keeps the logo bar's requests in one batch", () => {
    const plan = planRestyle(file({ Dashboard: { rows: [row1()], extra: merged } }), { logoLive: true, batchCells: 1 });
    const withLogo = plan.batches.filter((b) => b.some((r) => "mergeCells" in r || "updateDimensionProperties" in r || JSON.stringify(r).includes("IMAGE(")));
    expect(withLogo).toHaveLength(1);
  });

  it("stops when row 1's merges are not A1:J1 (or A1:C1 and D1:J1)", () => {
    const tall = { merges: [{ sheetId: 1, startRowIndex: 0, endRowIndex: 2, startColumnIndex: 0, endColumnIndex: 10 }] };
    const coachSplit = { merges: [{ sheetId: 1, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: 5 }, { sheetId: 1, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 5, endColumnIndex: 10 }] };
    const message = "Dashboard: row 1 merges other than A1:J1 (or A1:C1 and D1:J1), so the logo bar can't be built";
    for (const extra of [tall, coachSplit, { merges: [] }]) expect(planRestyle(file({ Dashboard: { rows: [row1()], extra } }), { logoLive: true }).unmapped).toEqual([message]);
  });

  it("stops rather than cover row 1 values the merges would drop", () => {
    const rows = [[cell({ value: "Title" }), cell({ value: "keep me" }), {}, cell({ value: "D1 text" }), cell({ value: "E1 text" })]];
    const plan = planRestyle(file({ Dashboard: { rows, extra: merged } }), { logoLive: true });
    expect(plan.unmapped).toEqual(["Dashboard: row 1 holds values the logo bar would cover (A1, B1, E1, D1)"]);
    expect(plan.requests).toEqual([]);
  });

  describe("a bar with the old sized picture (mode 4, 44 x 225)", () => {
    const OLD = `=IMAGE("${LOGO_URL}", 4, 44, 225)`;
    const old = (formula = OLD): RestyleCell => ({ userEnteredValue: { formulaValue: formula } });
    const dashboardWrites = (requests: readonly SheetsRequest[]) => requests.filter((r) => JSON.stringify(r).includes("IMAGE(") || JSON.stringify(r) === JSON.stringify(ALLOW_EXTERNAL_IMAGES_REQUEST));

    it("rewrites only A1's formula, the \"Allow access\" first in the same batch when it is off, then has nothing left", () => {
      for (const formula of [OLD, `=image( "${LOGO_URL}" ,4,44,225 )`]) {
        const read = file({ Dashboard: { rows: [[old(formula), {}, {}, title()]], extra: split } });
        const plan = planRestyle(read, { logoLive: true, batchCells: 1 });
        expect(plan.unmapped).toEqual([]);
        expect(plan.logo).toBe("present");
        expect(plan.report.logoUpdated).toBe(true);
        expect(plan.report.externalImages).toBe("switched on");
        expect(plan.requests.some((r) => "mergeCells" in r || "unmergeCells" in r)).toBe(false);
        const rewrite = { updateCells: { range: { sheetId: 1, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: 1 }, rows: [{ values: [{ userEnteredValue: { formulaValue: LOGO_FORMULA } }] }], fields: "userEnteredValue" } };
        expect(dashboardWrites(plan.requests)).toEqual([ALLOW_EXTERNAL_IMAGES_REQUEST, rewrite]);
        expect(plan.batches.filter((b) => dashboardWrites(b).length > 0)).toEqual([[ALLOW_EXTERNAL_IMAGES_REQUEST, rewrite]]);
        const after = apply(read, plan.requests);
        expect(at(after, "Dashboard", "A1").userEnteredValue).toEqual({ formulaValue: LOGO_FORMULA });
        const second = planRestyle(after, { logoLive: true });
        expect(second.requests).toEqual([]);
        expect([second.logo, second.report.logoUpdated]).toEqual(["present", false]);
      }
    });

    it("sends only the rewrite when the access is already on, and keeps A1's format", () => {
      const a1: RestyleCell = { ...old(), userEnteredFormat: { backgroundColorStyle: { rgbColor: api("#0C0F0D") }, horizontalAlignment: "LEFT", verticalAlignment: "MIDDLE", textFormat: { foregroundColorStyle: { rgbColor: api("#F1F3EE") }, fontFamily: "Rubik" } } };
      const read = file({ Dashboard: { rows: [[a1, {}, {}, title()]], extra: split } });
      read.properties!.importFunctionsExternalUrlAccessAllowed = true;
      const { plan, after } = restyled(read, false);
      expect(plan.report.externalImages).toBe("already on");
      expect(dashboardWrites(plan.requests)).toHaveLength(1);
      expect(at(after, "Dashboard", "A1")).toEqual({ ...a1, userEnteredValue: { formulaValue: LOGO_FORMULA } });
    });

    it("finishes a bar part-built with the old formula, writing the new one", () => {
      const { plan, after } = restyled(file({ Dashboard: { rows: [[old()]], extra: split } }), true);
      expect(plan.unmapped).toEqual([]);
      expect(plan.logo).toBe("built");
      expect(at(after, "Dashboard", "A1").userEnteredValue).toEqual({ formulaValue: LOGO_FORMULA });
      expect(planRestyle(after, { logoLive: true }).requests).toEqual([]);
    });
  });

  describe("the file's \"Allow access\" for pictures from outside Google", () => {
    /** The test file with the access as given (absent = off, as Google leaves it). */
    const withAccess = (read: RestyleRead, allowed?: boolean): RestyleRead => (allowed === undefined ? read : { ...read, properties: { ...read.properties, importFunctionsExternalUrlAccessAllowed: allowed } });
    const allows = (requests: readonly SheetsRequest[]) => requests.filter((r) => JSON.stringify(r) === JSON.stringify(ALLOW_EXTERNAL_IMAGES_REQUEST)).length;
    const imageBatch = (batches: readonly (readonly SheetsRequest[])[]) => batches.filter((b) => b.some((r) => JSON.stringify(r).includes("IMAGE(")));

    it("switches it on with a built bar, first in the bar's own batch, when it is off", () => {
      for (const access of [undefined, false]) {
        const plan = planRestyle(withAccess(file({ Dashboard: { rows: [row1()], extra: merged } }), access), { logoLive: true, batchCells: 1 });
        expect(plan.logo).toBe("built");
        expect(plan.report.externalImages).toBe("switched on");
        expect(allows(plan.requests)).toBe(1);
        const [bar] = imageBatch(plan.batches);
        expect(bar[0]).toEqual(ALLOW_EXTERNAL_IMAGES_REQUEST);
        expect(bar.some((r) => "mergeCells" in r)).toBe(true);
        expect(imageBatch(plan.batches)).toHaveLength(1);
      }
    });

    it("sends nothing for it when it is already on", () => {
      const plan = planRestyle(withAccess(file({ Dashboard: { rows: [row1()], extra: merged } }), true), { logoLive: true });
      expect(plan.logo).toBe("built");
      expect(plan.report.externalImages).toBe("already on");
      expect(allows(plan.requests)).toBe(0);
      expect(plan.requests.some((r) => "updateSpreadsheetProperties" in r)).toBe(false);
    });

    it("switches it on, once and alone, for a bar already present in a file where it is off, whether the PNG is live or not", () => {
      for (const logoLive of [true, false]) {
        const plan = planRestyle(file({ Dashboard: { rows: [[formula, {}, {}, title()]], extra: split } }), { logoLive, batchCells: 1 });
        expect(plan.logo).toBe("present");
        expect(plan.report.externalImages).toBe("switched on");
        expect(allows(plan.requests)).toBe(1);
        // Its own unit: with batches of one cell, the batch that carries it carries nothing else.
        expect(plan.batches.filter((b) => allows(b) > 0)).toEqual([[ALLOW_EXTERNAL_IMAGES_REQUEST]]);
      }
      const present = planRestyle(withAccess(file({ Dashboard: { rows: [[formula, {}, {}, title()]], extra: split } }), true), { logoLive: true });
      expect(present.report.externalImages).toBe("already on");
      expect(allows(present.requests)).toBe(0);
    });

    it("leaves it alone when there is no bar, since it can't be switched off again from the sheet", () => {
      const plan = planRestyle(file({ Dashboard: { rows: [row1()], extra: merged } }), { logoLive: false });
      expect(plan.logo).toBe("skipped");
      expect(plan.report.externalImages).toBe("not needed");
      expect(plan.requests.some((r) => "updateSpreadsheetProperties" in r)).toBe(false);
    });

    it("says nothing is needed when a stop on something unmapped leaves the bar unbuilt", () => {
      const rows = [row1(), [cell({ fill: "#123456" })]];
      const plan = planRestyle(file({ Dashboard: { rows, extra: merged } }), { logoLive: true });
      expect(plan.unmapped).toEqual(["Dashboard: fill #123456 at A2"]);
      expect(plan.logo).toBe("skipped");
      expect(plan.report.externalImages).toBe("not needed");
      expect(plan.requests).toEqual([]);
    });

    it("is idempotent: once applied, a second plan has no requests and finds it already on", () => {
      for (const rows of [[row1()], [[formula, {}, {}, title()]]]) {
        const { plan, after } = restyled(file({ Dashboard: { rows, extra: rows[0][0] === formula ? split : merged } }), true);
        expect(plan.report.externalImages).toBe("switched on");
        expect(after.properties?.importFunctionsExternalUrlAccessAllowed).toBe(true);
        const second = planRestyle(after, { logoLive: true });
        expect(second.requests).toEqual([]);
        expect(second.report.externalImages).toBe("already on");
      }
    });
  });
});

describe("planRestyle: the Logbook's phone layout", () => {
  /** The file with the Logbook as given (its layout, rows over the top, extras). */
  const withLogbook = (layout: "approved" | "today", rows?: RestyleCell[][], extra?: Partial<RestyleSheet>): RestyleRead => {
    const read = file();
    read.sheets = read.sheets!.map((s) => (s.properties.title === "Logbook" ? logbook(s.properties.sheetId, rows, extra, layout) : s));
    return read;
  };
  const layoutRequests = (requests: readonly SheetsRequest[]) => requests.filter((r) => "updateDimensionProperties" in r || "repeatCell" in r);
  const sizesOf = (read: RestyleRead) => {
    const data = read.sheets!.find((s) => s.properties.title === "Logbook")!.data![0];
    return { columns: data.columnMetadata!.map((m) => m.pixelSize), rows: data.rowMetadata!.map((m) => m.pixelSize) };
  };

  it("has nothing to do on a Logbook already laid out for phones", () => {
    const plan = planRestyle(withLogbook("approved"), { logoLive: false });
    expect(layoutRequests(plan.requests)).toEqual([]);
    expect(plan.report.logbookLayout).toBe("already");
  });

  it("narrows the columns, makes the exercise rows 42 px and wraps the names, only where they differ, then has nothing left", () => {
    const read = withLogbook("today");
    // Column A already at its new width, and Monday's first exercise row already 42 px.
    const data = read.sheets!.find((s) => s.properties.title === "Logbook")!.data![0];
    data.columnMetadata![0].pixelSize = 24;
    data.rowMetadata![6].pixelSize = 42;
    const { plan, after } = restyled(read);
    expect(plan.unmapped).toEqual([]);
    expect(plan.report.logbookLayout).toBe("changed");
    const dims = plan.requests.filter((r) => "updateDimensionProperties" in r).map((r) => r.updateDimensionProperties as { range: { sheetId: number; dimension: string; startIndex: number; endIndex: number }; properties: Record<string, unknown>; fields: string });
    // Sizes only: pixelSize alone in the mask, so a hidden row (a weekend block) would stay hidden.
    for (const d of dims) expect([d.range.sheetId, d.fields, Object.keys(d.properties)]).toEqual([6, "pixelSize", ["pixelSize"]]);
    const columns = dims.filter((d) => d.range.dimension === "COLUMNS");
    expect(columns.slice(0, 5).map((d) => [d.range.startIndex, d.range.endIndex, d.properties.pixelSize])).toEqual([[1, 2, 158], [2, 3, 40], [3, 4, 36], [4, 5, 58], [5, 6, 6]]);
    // One run per week's six lbs/reps columns; the spacers and NG, NH are left out.
    expect(columns.slice(5).map((d) => [d.range.startIndex, d.range.endIndex, d.properties.pixelSize])).toEqual(Array.from({ length: 52 }, (_, w) => [6 + 7 * w, 12 + 7 * w, 40]));
    const rows = dims.filter((d) => d.range.dimension === "ROWS").map((d) => [d.range.startIndex, d.range.endIndex, d.properties.pixelSize]);
    expect(rows).toEqual([[7, 15, 42], ...Array.from({ length: 6 }, (_, k) => [6 + 13 * (k + 1), 15 + 13 * (k + 1), 42])]);
    const want = logbookWidths("approved");
    want[0] = 24;
    expect(sizesOf(after).columns).toEqual(want);
    expect(sizesOf(after).rows).toEqual(sizesOf(withLogbook("approved")).rows);
    for (const r of EXERCISE_ROWS) expect(at(after, "Logbook", `B${r + 1}`).userEnteredFormat?.wrapStrategy).toBe("WRAP");
    const second = planRestyle(after, { logoLive: false });
    expect(second.requests).toEqual([]);
    expect(second.report.logbookLayout).toBe("already");
  });

  it("wraps only the names that don't wrap yet, with the wrap alone in the mask, keeping their other formats", () => {
    const named = cell({ value: "Bench", fill: "#FFF4CC", text: "#000000", font: "Lexend", size: 11 });
    const rows: RestyleCell[][] = Array.from({ length: 15 }, () => []);
    for (let r = 6; r <= 14; r++) rows[r] = [{}, r === 8 ? named : { ...cell({ value: "Row", text: "#0C0F0D", font: "Rubik" }), userEnteredFormat: { ...cell({ text: "#0C0F0D", font: "Rubik" }).userEnteredFormat, wrapStrategy: "WRAP" } }];
    const read = withLogbook("approved", rows);
    // Blocks 2 to 7 lose their wrap.
    for (const r of EXERCISE_ROWS.slice(9)) delete at(read, "Logbook", `B${r + 1}`).userEnteredFormat;
    const { plan, after } = restyled(read);
    const wraps = plan.requests.filter((r) => "repeatCell" in r).map((r) => r.repeatCell as { range: Range; cell: unknown; fields: string });
    for (const w of wraps) expect([w.fields, w.cell, w.range.startColumnIndex, w.range.endColumnIndex]).toEqual([WRAP_FIELD, { userEnteredFormat: { wrapStrategy: "WRAP" } }, 1, 2]);
    expect(wraps.map((w) => [w.range.startRowIndex, w.range.endRowIndex])).toEqual([[8, 9], ...Array.from({ length: 6 }, (_, k) => [6 + 13 * (k + 1), 15 + 13 * (k + 1)])]);
    expect(plan.requests.some((r) => "updateDimensionProperties" in r)).toBe(false);
    expect(at(after, "Logbook", "B9").userEnteredFormat?.wrapStrategy).toBe("WRAP");
    expect([fillAt(after, "Logbook", "B9"), textAt(after, "Logbook", "B9"), fontAt(after, "Logbook", "B9").fontFamily]).toEqual(["#F1F3EE", "#0C0F0D", "Rubik"]);
    expect(planRestyle(after, { logoLive: false }).requests).toEqual([]);
  });

  it("puts the layout in a batch of its own", () => {
    const plan = planRestyle(withLogbook("today"), { logoLive: false, batchCells: 1 });
    const withLayout = plan.batches.filter((b) => layoutRequests(b).length > 0);
    expect(withLayout).toHaveLength(1);
    expect(withLayout[0]).toEqual(layoutRequests(withLayout[0]));
  });

  it("takes the headings in any case and with spaces, a typed WEEK 1, and the real files' week formulas", () => {
    const rows: RestyleCell[][] = [[], [], [], [{}, {}, {}, {}, {}, {}, settled("Week 1")], [" # ", "EXERCISE", "wu sets ", "Sets", " reps"].map(settled)];
    expect(planRestyle(withLogbook("approved", rows), { logoLive: false }).unmapped).toEqual([]);
    const read = withLogbook("approved");
    expect([at(read, "Logbook", "G4").userEnteredValue, at(read, "Logbook", "MZ4").userEnteredValue]).toEqual([{ formulaValue: G4_FORMULA }, { formulaValue: MZ4_FORMULA }]);
    expect(planRestyle(read, { logoLive: false }).unmapped).toEqual([]);
  });

  it("counts an empty cell holding only a wrap as no format: no write, no report", () => {
    const wrapped = planRestyle(withLogbook("approved", [[]]), { logoLive: false });
    const bare = withLogbook("approved", [[]]);
    for (const r of EXERCISE_ROWS) at(bare, "Logbook", `B${r + 1}`).userEnteredFormat = undefined;
    const tabOf = (plan: ReturnType<typeof planRestyle>) => plan.report.tabs.find((t) => t.tab === "Logbook");
    expect(wrapped.requests.filter((r) => ("updateCells" in r || "repeatCell" in r) && JSON.stringify(r).includes('"sheetId":6'))).toEqual([]);
    expect(tabOf(wrapped)).toEqual(tabOf(planRestyle(bare, { logoLive: false })));
  });

  it("stops on a Logbook not shaped like the template's, saying why", () => {
    const stop = (detail: string) => [`Logbook: not laid out as the template (${detail}), so it can't be narrowed for phones`];
    const frozen = withLogbook("today");
    frozen.sheets!.find((s) => s.properties.title === "Logbook")!.properties.gridProperties = { frozenColumnCount: 3 };
    const plan = planRestyle(frozen, { logoLive: false });
    expect(plan.unmapped).toEqual(stop("3 frozen columns, not 6"));
    expect(plan.requests).toEqual([]);
    expect(plan.report.logbookLayout).toBe("not planned");
    const headings: RestyleCell[][] = [[], [], [], [{}, {}, {}, {}, {}, {}, settled("WEEK 10")], ["#", "Exercise", "Warm-up", "Sets", "Reps"].map(settled)];
    expect(planRestyle(withLogbook("today", headings), { logoLive: false }).unmapped).toEqual(stop("A5:E5 are not the exercise headings; G4 is not the WEEK 1 heading"));
    // A tab shifted a column: WEEK 52 is no longer at MZ4, so nothing is resized.
    const shifted = withLogbook("today");
    at(shifted, "Logbook", "MZ4").userEnteredValue = { formulaValue: '="WEEK 51"&IF(\'Daily Tracker\'!$B$6="","","")' };
    const shiftedPlan = planRestyle(shifted, { logoLive: false });
    expect(shiftedPlan.unmapped).toEqual(stop("MZ4 is not the WEEK 52 heading"));
    expect(shiftedPlan.requests).toEqual([]);
  });

  it("checks the layout after a real apply: nothing left, no border shape changed", async () => {
    let state = withLogbook("today");
    const call: GoogleApi = async (method, _url, body) => {
      if (method === "GET") return structuredClone(state);
      state = apply(state, (body as { requests: SheetsRequest[] }).requests);
      return {};
    };
    const result = await restyleSheet(call, "file1", { apply: true, logoLive: false });
    expect(result.plan.report.logbookLayout).toBe("changed");
    expect(result.afterApply).toEqual({ requests: 0, unmapped: [], logo: "skipped", borderChanges: { count: 0, cells: [] }, protectionChanges: { count: 0, rules: [] } });
  });
});

describe("logoUrlLive", () => {
  const answer = (status: number, type: string | null) => (async () => new Response(null, { status, headers: type ? { "content-type": type } : {} })) as unknown as typeof fetch;
  it("is true only on a 200 with image/png", async () => {
    expect(await logoUrlLive(answer(200, "image/png"))).toBe(true);
    expect(await logoUrlLive(answer(200, "text/html; charset=utf-8"))).toBe(false);
    expect(await logoUrlLive(answer(404, "image/png"))).toBe(false);
    expect(await logoUrlLive((async () => { throw new Error("offline"); }) as unknown as typeof fetch)).toBe(false);
  });
});

describe("restyleSheet", () => {
  /** The default-font write, told apart from the logo's "Allow access" (also an `updateSpreadsheetProperties`). */
  const isDefaultFont = (r: SheetsRequest) => isDeepStrictEqual(r, DEFAULT_FONT_REQUEST);
  /**
   * A fake Google holding one file: GET returns it, batchUpdate applies the requests. The default-font write is
   * taken, refused (an error) or ignored (answered, not stored) as `defaultFont` says.
   */
  function fake(read: RestyleRead, defaultFont: "take" | "refuse" | "ignore" | "timeout" = "take", afterWrite: (state: RestyleRead) => void = () => {}) {
    let state = structuredClone(read);
    const calls: string[] = [];
    const call: GoogleApi = async (method, url, body) => {
      calls.push(`${method} ${url.split("?")[0].split("/").pop()}`);
      if (method === "GET") {
        expect(decodeURIComponent(new URL(url).searchParams.get("fields")!)).toContain("textFormatRuns");
        return structuredClone(state);
      }
      const requests = (body as { requests: SheetsRequest[] }).requests;
      if (requests.some(isDefaultFont)) {
        if (defaultFont === "refuse") throw new Error("POST https://sheets.googleapis.com/v4/spreadsheets/x:batchUpdate -> 400 defaultFormat is read-only");
        if (defaultFont === "ignore") return {};
        if (defaultFont === "timeout") {
          state = apply(state, requests);
          throw new Error("The operation was aborted due to timeout");
        }
      }
      state = apply(state, requests);
      afterWrite(state);
      return {};
    };
    return { call, calls, state: () => state };
  }

  it("writes nothing without apply", async () => {
    const g = fake(file());
    const result = await restyleSheet(g.call, "file1", { apply: false, logoLive: false });
    expect(result.applied).toBe(false);
    expect(result.plan.requests.length).toBeGreaterThan(0);
    expect(g.calls).toEqual(["GET file1"]);
  });

  it("writes nothing when something is unmapped, even with apply", async () => {
    const g = fake(file({ Dashboard: { rows: [[cell({ fill: "#123456" })]] } }));
    const result = await restyleSheet(g.call, "file1", { apply: true, logoLive: false });
    expect(result.applied).toBe(false);
    expect(g.calls).toEqual(["GET file1"]);
  });

  const absentFont = () => file({ Supplements: { rows: [[cell({ size: 11 })]] } });

  it("sets the default font first, re-plans, applies, then re-reads and finds nothing left", async () => {
    const g = fake(absentFont());
    const result = await restyleSheet(g.call, "file1", { apply: true, logoLive: false });
    expect(result.applied).toBe(true);
    expect(result.defaultFont).toBe("set");
    expect(g.calls).toEqual(["GET file1", "POST file1:batchUpdate", "GET file1", "POST file1:batchUpdate", "GET file1"]);
    expect(result.afterApply).toEqual({ requests: 0, unmapped: [], logo: "skipped", borderChanges: { count: 0, cells: [] }, protectionChanges: { count: 0, rules: [] } });
    expect(g.state().properties!.defaultFormat!.textFormat!.fontFamily).toBe("Rubik");
    expect(fontAt(g.state(), "Supplements", "A1").fontFamily).toBeUndefined();
  });

  it("goes on when the default-font write is refused or ignored, writing Rubik to the cells instead", async () => {
    for (const mode of ["refuse", "ignore"] as const) {
      const g = fake(absentFont(), mode);
      const result = await restyleSheet(g.call, "file1", { apply: true, logoLive: false });
      expect(result.defaultFont).toBe(mode === "refuse" ? "refused" : "ignored");
      if (mode === "refuse") expect(result.defaultFontError).toContain("read-only");
      expect(result.afterApply).toEqual({ requests: 0, unmapped: [], logo: "skipped", borderChanges: { count: 0, cells: [] }, protectionChanges: { count: 0, rules: [] } });
      expect(g.state().properties!.defaultFormat!.textFormat!.fontFamily).toBe("Calibri");
      expect(fontAt(g.state(), "Supplements", "A1").fontFamily).toBe("Rubik");
    }
  });

  it("doesn't send the default font when it is already Rubik", async () => {
    const read = absentFont();
    read.properties!.defaultFormat!.textFormat!.fontFamily = "Rubik";
    const g = fake(read);
    const result = await restyleSheet(g.call, "file1", { apply: true, logoLive: false });
    expect(result.defaultFont).toBe("already");
    expect(g.calls).toEqual(["GET file1", "POST file1:batchUpdate", "GET file1"]);
    expect(result.afterApply!.requests).toBe(0);
  });

  it("with the logo bar: the default font alone first, then the bar's batch with the \"Allow access\" ahead of the bar, and nothing left", async () => {
    const read = file({ Dashboard: { rows: [[cell({ value: "COACHING DASHBOARD", fill: "#23272E", text: "#FFFFFF", font: "Oswald", size: 18, bold: true })]], extra: { merges: [{ sheetId: 1, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: 10 }] } } });
    const g = fake(read);
    const sent: SheetsRequest[][] = [];
    const recording: GoogleApi = async (method, url, body) => {
      if (method === "POST") sent.push((body as { requests: SheetsRequest[] }).requests);
      return g.call(method, url, body);
    };
    const result = await restyleSheet(recording, "file1", { apply: true, logoLive: true });
    expect(result.plan.logo).toBe("built");
    expect(result.plan.report.externalImages).toBe("switched on");
    expect(sent[0]).toEqual([DEFAULT_FONT_REQUEST]);
    const withAllow = sent.slice(1).filter((b) => b.some((r) => isDeepStrictEqual(r, ALLOW_EXTERNAL_IMAGES_REQUEST)));
    expect(withAllow).toHaveLength(1);
    const [bar] = withAllow;
    const allowAt = bar.findIndex((r) => isDeepStrictEqual(r, ALLOW_EXTERNAL_IMAGES_REQUEST));
    const barAt = bar.findIndex((r) => "unmergeCells" in r || "mergeCells" in r || JSON.stringify(r).includes("IMAGE("));
    expect(barAt).toBeGreaterThan(allowAt);
    expect(bar.filter((r) => isDeepStrictEqual(r, ALLOW_EXTERNAL_IMAGES_REQUEST))).toHaveLength(1);
    expect(g.state().properties!.importFunctionsExternalUrlAccessAllowed).toBe(true);
    expect(result.afterApply).toEqual({ requests: 0, unmapped: [], logo: "present", borderChanges: { count: 0, cells: [] }, protectionChanges: { count: 0, rules: [] } });
  });

  it("counts a default-font write that errored but landed as set", async () => {
    const g = fake(absentFont(), "timeout");
    const result = await restyleSheet(g.call, "file1", { apply: true, logoLive: false });
    expect(result.defaultFont).toBe("set");
    expect(result.defaultFontError).toBeUndefined();
    expect(fontAt(g.state(), "Supplements", "A1").fontFamily).toBeUndefined();
  });

  it("stops when the read has no default font", () => {
    const read = absentFont();
    delete read.properties!.defaultFormat!.textFormat!.fontFamily;
    expect(planRestyle(read, { logoLive: false }).unmapped).toEqual(["the file's default font is unknown (the read has no defaultFormat font)"]);
  });

  it("reports cells that lost or gained a border side, colours aside", async () => {
    const hairline = { style: "SOLID", width: 1, color: {}, colorStyle: { rgbColor: {} } };
    const read = file({ Logbook: { rows: [[cell({ borders: { bottom: hairline } }), cell({ borders: { top: hairline, left: hairline } })]] } });
    // A Google that, say, kept the shared edge on one cell only: B1 loses its left side.
    const g = fake(read, "take", (state) => {
      const b1 = state.sheets!.find((s) => s.properties.title === "Logbook")!.data![0].rowData![0].values![1];
      delete b1.userEnteredFormat?.borders?.left;
    });
    const result = await restyleSheet(g.call, "file1", { apply: true, logoLive: false });
    expect(result.afterApply!.borderChanges).toEqual({ count: 1, cells: ["Logbook!B1"] });
    const clean = await restyleSheet(fake(read).call, "file1", { apply: true, logoLive: false });
    expect(clean.afterApply!.borderChanges).toEqual({ count: 0, cells: [] });
  });

  it("reports protection rules whose open ranges, range or editors changed, or that are gone or new; not descriptions or order", async () => {
    const open = (c: number) => ({ sheetId: 2, startRowIndex: 5, endRowIndex: 420, startColumnIndex: c, endColumnIndex: c + 1 });
    const rules = () => [
      { protectedRangeId: 7, range: { sheetId: 2 }, description: "Coach only", editors: { users: ["Coach@Example.com", "a@example.com"] } },
      { protectedRangeId: 11, range: { sheetId: 2 }, description: "only the yellow cells", unprotectedRanges: [open(2), open(6)], editors: { users: ["coach@example.com"] } },
    ];
    const read = file({ "Daily Tracker": { extra: { protectedRanges: rules() } } });
    const tracker = (state: RestyleRead) => state.sheets!.find((s) => s.properties.title === "Daily Tracker")!;
    // A Google that drops the second rule's open ranges, as a description-only mask does.
    const dropped = await restyleSheet(fake(read, "take", (state) => delete tracker(state).protectedRanges![1].unprotectedRanges).call, "file1", { apply: true, logoLive: false });
    expect(dropped.afterApply!.protectionChanges).toEqual({ count: 1, rules: ["Daily Tracker rule 2"] });
    // Reordered open ranges, editors in another case and order, and new descriptions: no change.
    const same = await restyleSheet(
      fake(read, "take", (state) => {
        const [coach, open11] = tracker(state).protectedRanges!;
        coach.description = "Coach only, really";
        coach.editors = { users: ["a@example.com", "coach@example.com"] };
        open11.unprotectedRanges = [open(6), open(2)];
      }).call,
      "file1",
      { apply: true, logoLive: false },
    );
    expect(same.afterApply!.protectionChanges).toEqual({ count: 0, rules: [] });
    const gone = await restyleSheet(fake(read, "take", (state) => void (tracker(state).protectedRanges = tracker(state).protectedRanges!.filter((r) => r.protectedRangeId !== 7))).call, "file1", { apply: true, logoLive: false });
    expect(gone.afterApply!.protectionChanges).toEqual({ count: 1, rules: ["Daily Tracker rule 1 (gone)"] });
    const added = await restyleSheet(fake(read, "take", (state) => void (tracker(state).protectedRanges = [...rules(), { protectedRangeId: 20, range: { sheetId: 2 } }])).call, "file1", { apply: true, logoLive: false });
    expect(added.afterApply!.protectionChanges).toEqual({ count: 1, rules: ["Daily Tracker rule 3 (new)"] });
    const editor = await restyleSheet(fake(read, "take", (state) => tracker(state).protectedRanges![0].editors!.users!.push("b@example.com")).call, "file1", { apply: true, logoLive: false });
    expect(editor.afterApply!.protectionChanges).toEqual({ count: 1, rules: ["Daily Tracker rule 1"] });
    const warning = await restyleSheet(fake(read, "take", (state) => void (tracker(state).protectedRanges![1].warningOnly = true)).call, "file1", { apply: true, logoLive: false });
    expect(warning.afterApply!.protectionChanges).toEqual({ count: 1, rules: ["Daily Tracker rule 2"] });
    const clean = await restyleSheet(fake(read).call, "file1", { apply: true, logoLive: false });
    expect(clean.afterApply!.protectionChanges).toEqual({ count: 0, rules: [] });
  });

  it("says which batch failed and that running it again picks up", async () => {
    const g = fake(file());
    const failing: GoogleApi = async (method, url, body) => {
      if (method === "POST" && !(body as { requests: SheetsRequest[] }).requests.some(isDefaultFont)) throw new Error("POST https://sheets.googleapis.com/v4/spreadsheets/x:batchUpdate -> 500 boom");
      return g.call(method, url, body);
    };
    await expect(restyleSheet(failing, "file1", { apply: true, logoLive: false })).rejects.toThrow(/restyling failed at batch 1 of 1; 0 batches before it were applied, and running the restyle again picks up where it stopped \(.*boom\)$/);
  });

  it("says, when a batch fails, which protection rules had already changed, since a re-run cannot see it", async () => {
    const open = { sheetId: 2, startRowIndex: 5, endRowIndex: 420, startColumnIndex: 2, endColumnIndex: 4 };
    const read = file({ "Daily Tracker": { extra: { protectedRanges: [{ protectedRangeId: 11, range: { sheetId: 2 }, description: "Coach only", unprotectedRanges: [open], editors: { users: ["coach@example.com"] } }] } } });
    // An earlier write (here the default font) lands and empties the rule's open ranges; the next batch fails.
    const g = fake(read, "take", (state) => delete state.sheets!.find((s) => s.properties.title === "Daily Tracker")!.protectedRanges![0].unprotectedRanges);
    const failing: GoogleApi = async (method, url, body) => {
      if (method === "POST" && !(body as { requests: SheetsRequest[] }).requests.some(isDefaultFont)) throw new Error("500 boom");
      return g.call(method, url, body);
    };
    const error = await restyleSheet(failing, "file1", { apply: true, logoLive: false }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RestyleBatchError);
    expect((error as RestyleBatchError).protectionChanged).toEqual(["Daily Tracker rule 1"]);
    // The caller words the remedy; the message stays the batch's, and the cause is kept (so a timeout is still one).
    expect((error as RestyleBatchError).message).toMatch(/\(500 boom\)$/);
    expect(((error as RestyleBatchError).cause as Error).message).toBe("500 boom");
    // A failed read after the failed batch leaves the batch's own error as it was.
    let posted = false;
    const unreadable: GoogleApi = async (method, url, body) => {
      if (method === "POST" && !(body as { requests: SheetsRequest[] }).requests.some(isDefaultFont)) {
        posted = true;
        throw new Error("500 boom");
      }
      if (method === "GET" && posted) throw new Error("503 down");
      return g.call(method, url, body);
    };
    const unread = await restyleSheet(unreadable, "file1", { apply: true, logoLive: false }).catch((e: unknown) => e);
    expect(unread).toBeInstanceOf(RestyleBatchError);
    expect((unread as RestyleBatchError).protectionChanged).toBeUndefined();
  });
});
