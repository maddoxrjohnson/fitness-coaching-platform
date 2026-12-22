import type { GridRange, ProtectedRange } from "./protection";

/** What the restyle reads of a file: the shapes `spreadsheets.get` returns for `RESTYLE_FIELDS`. */

export type Rgb = { red?: number; green?: number; blue?: number; alpha?: number };
export type ColorStyle = { rgbColor?: Rgb; themeColor?: string };
export type Border = { style?: string; width?: number; color?: Rgb; colorStyle?: ColorStyle };
export type Side = "top" | "bottom" | "left" | "right";
export type Borders = Partial<Record<Side, Border>>;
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
export type TextRun = { startIndex?: number; format?: RestyleTextFormat };
/** One cell as `RESTYLE_FIELDS` reads it. */
export type RestyleCell = {
  userEnteredValue?: { stringValue?: string; formulaValue?: string; numberValue?: number; boolValue?: boolean } & Record<string, unknown>;
  userEnteredFormat?: CellFormat;
  textFormatRuns?: TextRun[];
};
type ConditionalRule = { ranges?: GridRange[]; booleanRule?: { condition?: unknown; format?: { backgroundColor?: Rgb; backgroundColorStyle?: ColorStyle; textFormat?: RestyleTextFormat } & Record<string, unknown> }; gradientRule?: unknown };
type Chart = { chartId?: number; spec?: Record<string, unknown> & { basicChart?: { series?: ({ color?: Rgb; colorStyle?: ColorStyle } & Record<string, unknown>)[] } & Record<string, unknown> } };
export type BandProps = Record<string, unknown>;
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
