/**
 * What the readers of hand-typed tabs on a linked client sheet share: the `spreadsheets.get` shapes and fields mask,
 * picking a tab's grid (from A1 or another start cell) out of the response, checking its labels, taking one cell as
 * typed, spotting what Update sheet's plain-value write would lose (chips, links behind other text, text formatted in
 * part), comparing what was read with what the app would write, and saying why it must not be saved. Pure, and every
 * message names cells only, never what a cell holds.
 */
import { cellIndex } from "./a1";
import { sameAddress } from "./cell-link";

/** A run of a cell's text from `startIndex` (0 when absent) to the next run; `format` holds only what differs from the cell's own format (only `link(uri)` when the fields mask asks for no more). */
type SheetTextRun = { startIndex?: number; format?: { link?: { uri?: string } } & Record<string, unknown> };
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
type SheetReadData = { startRow?: number; startColumn?: number; rowMetadata?: { hiddenByUser?: boolean }[]; rowData?: { values?: SheetReadCell[] }[] };
export type SheetReadResponse = { sheets?: { properties?: { title?: string }; data?: SheetReadData[] }[] };

/** One `spreadsheets.get` with this mask gives each cell as typed, as computed and as shown, its number format (with its pattern), any link or smart chip it carries, and its text's formatting runs. */
export const SHEET_READ_FIELDS =
  "sheets(properties(title),data(startRow,startColumn,rowData(values(userEnteredValue,effectiveValue,formattedValue,effectiveFormat(numberFormat(type,pattern)),userEnteredFormat(textFormat(link)),hyperlink,textFormatRuns(startIndex,format),chipRuns))))";

/** One tab as read: `rows[r][c]` from A1, holding only the cells the read returned. */
export type SheetTabRead = { rows: readonly (readonly SheetReadCell[])[] };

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

/** A tab holding only the given grids, each put at its own start row and column. */
export function tabFromGrids(grids: readonly SheetReadData[]): SheetTabRead {
  const rows: SheetReadCell[][] = [];
  for (const { startRow = 0, startColumn = 0, rowData = [] } of grids)
    rowData.forEach((row, r) => (row.values ?? []).forEach((cell, c) => ((rows[startRow + r] ??= [])[startColumn + c] = cell)));
  return { rows };
}

/** One cell of a tab by its A1 name; an empty one when the read left it, or the whole tab, out. */
export function cellOf(tab: SheetTabRead | undefined, a1: string): SheetReadCell {
  const { row, column } = cellIndex(a1);
  return tab?.rows[row]?.[column] ?? {};
}

/** The text a cell shows by its value ("" for a number, an error or an empty cell). */
export const shownText = (tab: SheetTabRead | undefined, a1: string): string => cellOf(tab, a1).effectiveValue?.stringValue ?? "";

/** The cells of `labels` (label by A1 name) whose text differs from the template's label, spaces around it aside. */
export const labelsThatDiffer = (tab: SheetTabRead, labels: Readonly<Record<string, string>>): string[] =>
  Object.entries(labels)
    .filter(([a1, label]) => shownText(tab, a1).trim() !== label)
    .map(([a1]) => a1);

/** Whether anything is typed in a cell, a smart chip included. */
export const holdsSomething = (cell: SheetReadCell): boolean => cell.userEnteredValue !== undefined || !!cell.chipRuns?.length;

type NumberFormat = NonNullable<SheetReadCell["effectiveFormat"]>["numberFormat"];
const DATE_FORMATS = new Set(["DATE", "TIME", "DATE_TIME"]);
/** Whether a number format shows a date, a time or both. */
export const isDateFormat = (format: NumberFormat): boolean => DATE_FORMATS.has(format?.type ?? "");
/** Whether a number format is the template's `0.0`. */
export const isOneDecimalFormat = (format: NumberFormat): boolean => format?.type === "NUMBER" && format.pattern === "0.0";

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
    if (isDateFormat(cell.effectiveFormat?.numberFormat)) return { problem: `${at} is a date or time (a range such as 8-10 typed into a cell that is not text turns into one); retype it on the sheet as text` };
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

/**
 * What Update sheet's plain-value write would lose from a cell whose typed text is `text` (a smart chip, a link to
 * anything but its own text, or formatting on part of the text), as the message to show, or null when nothing would be
 * lost. `at` names the cell, `chip` words the chip message, and `mailto` is as for `linkBehindText`.
 */
export function lostByPlainWrite(
  cell: SheetReadCell,
  at: string,
  text: string,
  { chip = "(a link or person shown as a chip); type the address itself", mailto = false }: { chip?: string; mailto?: boolean } = {},
): string | null {
  // A chip keeps only its title or a placeholder as typed text, so it could compare as equal and still be lost.
  if (cell.chipRuns?.length) return `${at} holds a smart chip ${chip} on the sheet`;
  // The app writes plain text, so a link hidden behind other text would be lost; a typed address Sheets linked to
  // itself, alone or in a sentence (a form video in a note), is fine.
  if (linkBehindText(cell, text, { mailto })) return `${at} holds a link behind other text; type the address itself on the sheet`;
  // The app writes plain text, so bold, a colour or the like on part of it would be lost.
  if (formattedInPart(cell)) return `${at} holds text formatted in part (bold, colour and the like); Update sheet would drop that formatting, so retype the text on the sheet (Clear formatting would also wipe the cell's own font and wrap)`;
  return null;
}

/** A cell's value as typed, or why the app cannot take it: `typedCellValue`'s reasons, then anything the app's own write would lose. */
export function plainCellValue(cell: SheetReadCell, at: string): ReturnType<typeof typedCellValue> {
  const got = typedCellValue(cell, at);
  if ("problem" in got) return got;
  const problem = lostByPlainWrite(cell, at, String(got.value));
  return problem === null ? got : { problem };
}

export type SheetCellDiffs = {
  /** Cells where Update sheet would put something else than the sheet holds now. */
  differ: string[];
  /** Cells that would read the same but be stored another way: a number held as text or text as a number, or spaces around the text dropped. */
  sameText: string[];
};

/** Compares what the app would write to each cell with what the sheet holds as typed. `clean` takes the held text to the form the app stores. */
export function cellDiffs(
  cells: readonly { at: string; would: unknown; holds: string | number }[],
  clean: (text: string) => string = (text) => text.trim(),
): SheetCellDiffs {
  const changed = cells.filter(({ would, holds }) => would !== holds);
  const readsTheSame = ({ would, holds }: (typeof cells)[number]) => would !== undefined && clean(String(holds)) === String(would);
  return { differ: changed.filter((c) => !readsTheSame(c)).map(({ at }) => at), sameText: changed.filter(readsTheSame).map(({ at }) => at) };
}

/** What a part read from the sheet is checked on before it may be saved. `otherChanges` is the number of plan fields outside the part that saving would change (it must be none: a reader only adds its part). */
export type PartSaveInput = { read: { problems: string[] }; hasPlan: boolean; alreadyManaged: boolean; valid: boolean; diffs: SheetCellDiffs; otherChanges: number };

/** How the refusals name a part: "the {name}", "edit {pronoun}", "N {cells} cell(s)", "N {problems}" and "outside {outside}". */
type PartWords = { name: string; pronoun: "it" | "them"; cells: string; problems: string; outside: string };

/** Why a part read from the sheet must not be saved; empty means it may be. */
export function partSaveRefusals(input: PartSaveInput, { name, pronoun, cells, problems, outside }: PartWords): string[] {
  const refusals: string[] = [];
  if (!input.hasPlan) refusals.push(`the client has no saved plan to add the ${name} to`);
  if (input.alreadyManaged) refusals.push(`the app already manages this client's ${name} (edit ${pronoun} in the plan editor)`);
  if (input.read.problems.length) refusals.push(`${input.read.problems.length} ${problems}`);
  if (!input.valid) refusals.push(`the plan with the ${name} does not validate`);
  if (input.diffs.differ.length) refusals.push(`${input.diffs.differ.length} ${cells} cell(s) would change at the next Update sheet`);
  if (input.otherChanges) refusals.push(`${input.otherChanges} plan field(s) outside ${outside} would change`);
  return refusals;
}
