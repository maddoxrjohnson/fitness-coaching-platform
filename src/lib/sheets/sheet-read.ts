/**
 * What the readers of hand-typed tabs on a linked client sheet share: the `spreadsheets.get` shapes, picking a tab's
 * grid (from A1 or another start cell) out of the response, taking one cell as typed, and spotting what Update sheet's
 * plain-value write would lose (links behind other text, text formatted in part). Pure, and every message names cells
 * only, never what a cell holds.
 */
import { sameAddress } from "./cell-link";
import { cellIndex } from "./sheet-write";

/** A run of a cell's text from `startIndex` (0 when absent) to the next run; `format` holds only what differs from the cell's own format (only `link(uri)` when the fields mask asks for no more). */
export type SheetTextRun = { startIndex?: number; format?: { link?: { uri?: string } } & Record<string, unknown> };
type ApiValue = { stringValue?: string; numberValue?: number; boolValue?: boolean; formulaValue?: string; errorValue?: unknown };
/** One cell as typed, as computed and as shown, its number format, and any link or smart chip it carries (when the fields mask asks for them). */
export type SheetReadCell = {
  userEnteredValue?: ApiValue;
  effectiveValue?: ApiValue;
  formattedValue?: string;
  /** `pattern` comes back only when the fields mask asks for it (the day notes reader checks water's `0.0`). */
  effectiveFormat?: { numberFormat?: { type?: string; pattern?: string } };
  /**
   * `textFormat.link` is a link set on the whole cell's format, which the text runs inherit where they set no link of
   * their own. Update sheet's value write sets it anew: the text's own address or none (see `writtenLink`).
   */
  userEnteredFormat?: { textFormat?: { link?: { uri?: string } } };
  hyperlink?: string;
  textFormatRuns?: SheetTextRun[];
  chipRuns?: { startIndex?: number; chip?: unknown }[];
};
export type SheetReadData = { startRow?: number; startColumn?: number; rowMetadata?: { hiddenByUser?: boolean }[]; rowData?: { values?: SheetReadCell[] }[] };
export type SheetReadResponse = { sheets?: { properties?: { title?: string }; data?: SheetReadData[] }[] };

/** The read's grid of tab `title` from A1. Throws when the file has no such tab or the read did not start at A1. */
export function gridFromA1(body: SheetReadResponse, title: string): SheetReadData {
  return gridFrom(body, title, "A1");
}

/** The read's grid of tab `title` that starts at cell `start` (as "M10"). Throws when the file has no such tab or no grid starts there. */
export function gridFrom(body: SheetReadResponse, title: string, start: string): SheetReadData {
  const sheet = (body.sheets ?? []).find((s) => s.properties?.title === title);
  if (!sheet) throw new Error(`the file has no ${title} tab`);
  const { row, column } = cellIndex(start);
  const data = (sheet.data ?? []).find((d) => (d.startRow ?? 0) === row && (d.startColumn ?? 0) === column);
  if (!data) throw new Error(`the read did not return the ${title} tab from ${start}`);
  return data;
}

const DATE_FORMATS = new Set(["DATE", "TIME", "DATE_TIME"]);

/**
 * A cell's value as typed ("" when empty), or why the app cannot take it: a formula, an error, TRUE/FALSE, a date or
 * time, or a number shown another way than its plain text. `at` names the cell in the message, as "Tab!A1".
 */
export function typedCellValue(cell: SheetReadCell, at: string): { value: string | number } | { problem: string } {
  const typed = cell.userEnteredValue ?? {};
  if (typed.formulaValue !== undefined) return { problem: `${at} holds a formula` };
  if (typed.errorValue !== undefined) return { problem: `${at} holds an error value` };
  if (typed.boolValue !== undefined) return { problem: `${at} holds TRUE or FALSE, not text` };
  if (typed.numberValue !== undefined) {
    if (DATE_FORMATS.has(cell.effectiveFormat?.numberFormat?.type ?? "")) return { problem: `${at} is a date or time (a range such as 8-10 typed into a cell that is not text turns into one); retype it on the sheet as text` };
    // The app would write the number's plain text, so a number shown any other way ("80%" for 0.8, "3.0") would change on the sheet.
    if (cell.formattedValue !== String(typed.numberValue)) return { problem: `${at} is a number shown through a number format (a percent, fixed decimals or the like); retype it on the sheet as text` };
    return { value: typed.numberValue };
  }
  return { value: typed.stringValue ?? "" };
}

/**
 * Whether a link sits behind other text: each run's link against its own slice of the typed text, the cell's own
 * link (`hyperlink`) against the whole text unless it is one of those runs' links, and a link on the cell's format
 * against the whole text always (the runs fall back to it; Update sheet keeps it only on text that is one address, so a label linked that way would lose its link). A
 * typed address Sheets linked to itself (in its own spelling), alone or in a sentence, is fine; with `mailto`, so is a typed email address
 * linked as "mailto:" plus itself. An empty or blank cell is never refused: the link sits on no text, so the read
 * loses nothing. Needs `hyperlink`, `textFormatRuns(startIndex,format)` and
 * `userEnteredFormat(textFormat(link))` in the fields mask.
 */
export const linkBehindText = (cell: SheetReadCell, typed: string, { mailto = false }: { mailto?: boolean } = {}): boolean => {
  if (typed.trim() === "") return false;
  const behind = (uri: string, text: string) => !sameAddress(uri, text.trim()) && !(mailto && sameAddress(uri, `mailto:${text.trim()}`));
  const runs = cell.textFormatRuns ?? [];
  const linked = runs.flatMap((run, i) => {
    const uri = run.format?.link?.uri;
    return uri === undefined ? [] : [{ uri, text: typed.slice(run.startIndex ?? 0, runs[i + 1]?.startIndex ?? typed.length) }];
  });
  if (linked.some(({ uri, text }) => behind(uri, text))) return true;
  // A link on the cell's format opens from every part of the text no run links elsewhere, and Update sheet sets it only
  // to the address the whole text is, so only the whole text may be its address. (A format link that runs cover entirely is still refused: harmless
  // once written, but the safe side.)
  const formatLink = cell.userEnteredFormat?.textFormat?.link?.uri;
  if (formatLink !== undefined && behind(formatLink, typed)) return true;
  // The cell's own link counts too, unless it is one of the runs' links (checked above against its own text).
  return cell.hyperlink !== undefined && !linked.some(({ uri }) => uri === cell.hyperlink) && behind(cell.hyperlink, typed);
};

/** The styling Sheets itself gives a linked run (underlined, blue); not the coach's own formatting. */
const LINK_STYLE_KEYS = new Set(["underline", "foregroundColor", "foregroundColorStyle"]);

/**
 * Whether part of the cell's text carries a format of its own other than a link (bold, a colour and the like), which
 * Update sheet would drop since it writes plain values. Needs `textFormatRuns(startIndex,format)` in the fields mask.
 */
export const formattedInPart = (cell: SheetReadCell): boolean =>
  (cell.textFormatRuns ?? []).some((run) => {
    const linked = run.format?.link !== undefined;
    return Object.entries(run.format ?? {}).some(
      ([key, value]) => key !== "link" && value !== undefined && !(linked && LINK_STYLE_KEYS.has(key)),
    );
  });
