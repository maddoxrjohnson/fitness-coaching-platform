import { plural } from "../plural";
import { a1, cellIndex, quoted } from "./a1";
import { CLIENT_FILE_LOCALE, CLIENT_FILE_TIME_ZONE, CLIENT_TABS, type CellWrite, type ClientFileWrites, outsideTextLiterals } from "./client-file";
import { MANAGED_FORMULA_ADDRESSES } from "./client-formulas";
import { REFERENCE_CHECK_FIELDS, type SheetFormulasMeta, referenceProblems } from "./convert-in-place";
import type { GoogleApi } from "./google-api-type";
import type { ConditionalFormatRule } from "./highlight";
import { type ProtectedRange, type TabProtection, fileOwnerEmail, hideOwnerIn, protectionProblems } from "./protection";
import type { TypedCells } from "./sheet-write";
import type { RowSpan } from "./training-cells";

/**
 * Reading a client file and saying what is wrong with it, one line per problem and none when it is right: before a
 * write (tabs, time zone, locale, managed formulas), after one (what was written, protection, error values, hidden
 * rows, lost references), and who it is shared with. Only GETs; nothing here writes to a file.
 */

const DRIVE = "https://www.googleapis.com/drive/v3/files";
const SHEETS = "https://sheets.googleapis.com/v4/spreadsheets";

/** "7 problems: a; b; c": how many there are, naming the first `shown`. */
export const problemList = (problems: readonly string[], shown: number) => `${plural(problems.length, "problem")}: ${problems.slice(0, shown).join("; ")}`;

type SheetMeta = {
  properties?: { timeZone?: string; locale?: string };
  sheets: { properties: { sheetId: number; title: string; hidden?: boolean }; protectedRanges?: ProtectedRange[]; conditionalFormats?: ConditionalFormatRule[] }[];
};

function sheetMeta(api: GoogleApi, id: string): Promise<SheetMeta> {
  const fields = "properties(timeZone,locale),sheets(properties(sheetId,title,hidden),protectedRanges(protectedRangeId,range,namedRangeId,warningOnly,editors,unprotectedRanges,description),conditionalFormats)";
  return api("GET", `${SHEETS}/${id}?fields=${encodeURIComponent(fields)}`) as Promise<SheetMeta>;
}

/** Each tab of a metadata read with its protection rules, as `protectionProblems` and `protectionRequests` take them. */
const tabProtection = (meta: SheetMeta): TabProtection[] => meta.sheets.map((s) => ({ sheetId: s.properties.sheetId, title: s.properties.title, rules: s.protectedRanges ?? [] }));

/** A cell that shows one of Sheets' error values; the whole cell, so notes such as "#N/A this week" do not count. */
export const ERROR_VALUE = /^#(REF!|N\/A|NAME\?|VALUE!|DIV\/0!|NUM!|NULL!|ERROR!)$/;

/** Ranges per read-back call; a request with thousands of them is too long for a URL. */
const READ_CHUNK = 100;

/** Values (or, with FORMULA, what was typed: formulas as text) of many ranges, asked in chunks so the URL stays short; one entry per range, in order. */
export async function batchGet(api: GoogleApi, id: string, ranges: string[], render: "UNFORMATTED_VALUE" | "FORMATTED_VALUE" | "FORMULA"): Promise<unknown[][][]> {
  const out: unknown[][][] = [];
  for (let i = 0; i < ranges.length; i += READ_CHUNK) {
    const q = ranges.slice(i, i + READ_CHUNK).map((r) => `ranges=${encodeURIComponent(r)}`).join("&");
    const res = (await api("GET", `${SHEETS}/${id}/values:batchGet?${q}&valueRenderOption=${render}`)) as { valueRanges: { values?: unknown[][] }[] };
    out.push(...res.valueRanges.map((v) => v.values ?? []));
  }
  return out;
}

/** What every cell of `tabs` holds as typed (formulas as their text), by tab and A1 address, empty cells left out; each tab is read whole, as one range. */
export async function typedCells(api: GoogleApi, id: string, tabs: readonly string[]): Promise<TypedCells> {
  const got = await batchGet(api, id, tabs.map(quoted), "FORMULA");
  return Object.fromEntries(tabs.map((tab, i) => [tab, Object.fromEntries(got[i].flatMap((row, r) => row.flatMap((v, c) => (v === "" || v === null || v === undefined ? [] : [[a1(c, r), v]]))))]));
}

/**
 * Formulas on `tabs` whose text holds a lost reference (`#REF!`) outside a text literal, one problem per cell, naming
 * only the address. Sheets rewrites a reference to a deleted tab that way, and inside IFERROR such a formula shows a
 * blank, not an error value, so `errorCells` would not see it. Each tab is read whole, as typed.
 */
export async function lostReferenceFormulas(api: GoogleApi, id: string, tabs: readonly string[]): Promise<string[]> {
  const typed = await typedCells(api, id, tabs);
  return Object.entries(typed).flatMap(([tab, cells]) =>
    Object.entries(cells)
      .filter(([, v]) => typeof v === "string" && v.startsWith("=") && outsideTextLiterals(v).includes("#REF!"))
      .map(([address]) => `${tab}!${address} holds a formula with a lost reference (#REF!)`),
  );
}

/**
 * Where a spreadsheet shows an error value, as "Tab!R<row>C<column>=<error>". Pass the file's tab `titles` when they
 * are already known (see `clientFileMeta`), so the metadata is not read again.
 */
export async function errorCells(api: GoogleApi, id: string, titles?: readonly string[]): Promise<Set<string>> {
  const tabs = titles ?? (await sheetMeta(api, id)).sheets.map((s) => s.properties.title);
  const shown = await batchGet(api, id, tabs.map(quoted), "FORMATTED_VALUE");
  const keys = new Set<string>();
  shown.forEach((rows, i) => rows.forEach((row, r) => row.forEach((v, c) => {
    const hit = typeof v === "string" ? ERROR_VALUE.exec(v) : null;
    if (hit) keys.add(`${tabs[i]}!R${r + 1}C${c + 1}=${hit[0]}`);
  })));
  return keys;
}

/** Problems with a client file's tab list: it must be exactly `expected` (so no Coaching and no Food Menu). */
function tabProblems(titles: readonly string[], expected: readonly string[]): string[] {
  const problems: string[] = [];
  for (const t of expected) if (!titles.includes(t)) problems.push(`missing tab "${t}"`);
  for (const t of titles) if (!expected.includes(t)) problems.push(`unexpected tab "${t}"`);
  return problems;
}

/** The smallest block of cells that holds every one of `addresses` (zero-based, inclusive). */
type Span = { top: number; left: number; bottom: number; right: number };

export function spanOf(addresses: readonly string[]): Span {
  const at = addresses.map(cellIndex);
  return { top: Math.min(...at.map((c) => c.row)), left: Math.min(...at.map((c) => c.column)), bottom: Math.max(...at.map((c) => c.row)), right: Math.max(...at.map((c) => c.column)) };
}

/** A span on a tab as an A1 range for a values read. */
export const spanRange = (tab: string, span: Span) => `${quoted(tab)}!${a1(span.left, span.top)}:${a1(span.right, span.bottom)}`;

/** The cell at `address` in the rows read for `span`. Sheets leaves out trailing empty rows and cells, so a missing one reads as undefined. */
export function cellIn(rows: unknown[][] | undefined, span: Span, address: string): unknown {
  const { row, column } = cellIndex(address);
  return rows?.[row - span.top]?.[column - span.left];
}

/**
 * What one read of a client file's metadata gives: its tab titles, their sheet ids by title, each tab's protection
 * rules, each tab's conditional formats by title (in the file's order, so a rule's index is its position), and what
 * the metadata shows to be wrong.
 */
export type ClientFileMeta = { titles: string[]; tabIds: Record<string, number>; protection: TabProtection[]; conditionalFormats: Record<string, ConditionalFormatRule[]>; problems: string[] };

/**
 * Reads a client file's metadata once and checks what it alone can show and a write must not change: the tabs are
 * exactly the nine client tabs (no Plan, Coaching or Food Menu); the time zone is the client file's; and the locale
 * is the one the app's formula text is written for. Protection is not among `problems`: Update sheet and a draft set
 * it in their own write, so a file with the wrong protection is repaired, not refused, and the read-back checks it
 * (see `checkClientFile`).
 */
export async function clientFileMeta(api: GoogleApi, id: string): Promise<ClientFileMeta> {
  const meta = await sheetMeta(api, id);
  const titles = meta.sheets.map((s) => s.properties.title);
  const problems = tabProblems(titles, CLIENT_TABS);
  if (meta.properties?.timeZone !== CLIENT_FILE_TIME_ZONE) problems.push(`the file time zone is ${meta.properties?.timeZone}, not ${CLIENT_FILE_TIME_ZONE}`);
  if (meta.properties?.locale !== CLIENT_FILE_LOCALE) problems.push(`the file locale is ${meta.properties?.locale}, not ${CLIENT_FILE_LOCALE}`);
  return {
    titles,
    tabIds: Object.fromEntries(meta.sheets.map((s) => [s.properties.title, s.properties.sheetId])),
    protection: tabProtection(meta),
    conditionalFormats: Object.fromEntries(meta.sheets.map((s) => [s.properties.title, s.conditionalFormats ?? []])),
    problems,
  };
}

/**
 * The loose protection check a converted file is held to: every tab has some rule, and not only warning-only ones.
 * A conversion leaves the hand-made rules as they are, and the next Update sheet replaces them with the app's.
 */
function someProtectionProblems(protection: readonly TabProtection[]): string[] {
  const problems: string[] = [];
  for (const tab of protection) {
    if (tab.rules.length === 0) problems.push(`tab "${tab.title}" is not protected`);
    else if (tab.rules.every((r) => r.warningOnly)) problems.push(`tab "${tab.title}" is only warning-protected`);
  }
  return problems;
}

/** The words of a managed-cell problem, shared so Update sheet can tell the coach how to get out of it. */
export const MANAGED_CELL_PROBLEM = "must hold a formula the app manages";

/**
 * Managed formula cells (`MANAGED_FORMULA_ADDRESSES`) that do not hold a formula, one problem per cell: each tab is
 * read as typed (FORMULA) as one range spanning its managed cells. A tab the file lacks is skipped (the tab check
 * reports it). The messages say only whether the cell is empty, never what it holds.
 */
async function managedFormulaProblems(api: GoogleApi, id: string, titles: readonly string[]): Promise<string[]> {
  const tabs = [...MANAGED_FORMULA_ADDRESSES].filter(([tab]) => titles.includes(tab)).map(([tab, cells]) => ({ tab, cells: [...cells], span: spanOf([...cells]) }));
  const got = await batchGet(api, id, tabs.map(({ tab, span }) => spanRange(tab, span)), "FORMULA");
  const problems: string[] = [];
  tabs.forEach(({ tab, cells, span }, i) => {
    for (const a of cells) {
      const have = cellIn(got[i], span, a);
      if (typeof have === "string" && have.startsWith("=")) continue;
      problems.push(`${tab}!${a} ${MANAGED_CELL_PROBLEM} but ${have === undefined || have === null || have === "" ? "is empty" : "holds a plain value"}`);
    }
  });
  return problems;
}

/**
 * Checks what a client file's state must be, whoever wrote it and whether or not a write is about to happen:
 * everything `clientFileMeta` checks (tabs, time zone, locale; not protection), and that every managed formula cell holds
 * a formula. Pass `meta` when the caller has already read the metadata, so it is not read again.
 */
export async function fileStateProblems(api: GoogleApi, id: string, opts: { meta?: ClientFileMeta } = {}): Promise<string[]> {
  const meta = opts.meta ?? (await clientFileMeta(api, id));
  return [...meta.problems, ...(await managedFormulaProblems(api, id, meta.titles))];
}

const isFormula = (cell: CellWrite): cell is { formula: string } => typeof cell === "object";

/**
 * Reads the cells of `writes` back and reports each that does not hold what was written: every plain value reads back
 * as written; every formula reads back, as typed, as exactly the text written, and is not stored as text (its value
 * would be its own text); and no cell written as a plain value holds a formula instead. Each tab is read back as one
 * range spanning its written cells and, if it was sent formulas, once more as typed (FORMULA) over the same cells,
 * so a check costs a few reads, not one per cell. A formula's computed value is not compared with anything.
 */
export async function writtenCellProblems(api: GoogleApi, id: string, writes: ClientFileWrites): Promise<string[]> {
  const problems: string[] = [];

  // Every written cell, formulas included: a formula stored as text shows its own text as its value, which is how it is told from a real formula.
  const tabs = Object.entries(writes).map(([tab, cells]) => [tab, Object.entries(cells)] as const).filter(([, cells]) => cells.length > 0);
  const spans = tabs.map(([, cells]) => spanOf(cells.map(([address]) => address)));
  const got = await batchGet(api, id, tabs.map(([tab], i) => spanRange(tab, spans[i])), "UNFORMATTED_VALUE");
  tabs.forEach(([tab, cells], i) => {
    for (const [a, want] of cells) {
      // Sheets leaves out trailing empty rows and cells, so a missing one reads as empty.
      const have = cellIn(got[i], spans[i], a);
      if (isFormula(want)) {
        if (have === want.formula) problems.push(`${tab}!${a} holds the formula as text, not as a formula`);
        continue;
      }
      const same = typeof want === "number" ? typeof have === "number" && Math.abs(have - want) < 1e-9 : (have ?? "") === want;
      if (!same) problems.push(`${tab}!${a} reads back ${JSON.stringify(have)} but ${JSON.stringify(want)} was written`);
    }
  });

  // As typed: each tab that was sent a formula, over all its written cells, so a plain value beside the formulas is seen too.
  const typed = Object.entries(writes)
    .filter(([, cells]) => Object.values(cells).some(isFormula))
    .map(([tab, cells]) => ({ tab, cells: Object.entries(cells), span: spanOf(Object.keys(cells)) }));
  const entered = await batchGet(api, id, typed.map(({ tab, span }) => spanRange(tab, span)), "FORMULA");
  typed.forEach(({ tab, cells, span }, i) => {
    for (const [a, want] of cells) {
      const have = cellIn(entered[i], span, a);
      if (isFormula(want)) {
        if (have !== want.formula) problems.push(`${tab}!${a} reads back ${JSON.stringify(have)} but the formula ${JSON.stringify(want.formula)} was written`);
      } else if (typeof have === "string" && have.startsWith("=") && have !== want) {
        problems.push(`${tab}!${a} reads back the formula ${JSON.stringify(have)} but the plain value ${JSON.stringify(want)} was written`);
      }
    }
  });
  return problems;
}

/**
 * Rows of `rows` that the file still hides, one problem per span, naming only the tab and the rows. One
 * `spreadsheets.get` of column A of each span whose field mask returns row properties, never cell values; no call
 * when there are no rows. A span whose rows do not all come back counts as a problem, so a read that proves nothing
 * never passes.
 */
export async function hiddenRowProblems(api: GoogleApi, id: string, rows: readonly RowSpan[]): Promise<string[]> {
  if (rows.length === 0) return [];
  const ranges = rows.map(({ tab, first, last }) => `ranges=${encodeURIComponent(`${quoted(tab)}!A${first}:A${last}`)}`).join("&");
  const fields = "sheets(properties(title),data(startRow,rowMetadata(hiddenByUser)))";
  const meta = (await api("GET", `${SHEETS}/${id}?${ranges}&fields=${encodeURIComponent(fields)}`)) as {
    sheets?: { properties?: { title?: string }; data?: { startRow?: number; rowMetadata?: { hiddenByUser?: boolean }[] }[] }[];
  };
  return rows.flatMap(({ tab, first, last }) => {
    const read = (meta.sheets ?? []).filter((s) => s.properties?.title === tab).flatMap((s) => s.data ?? []).find((d) => (d.startRow ?? 0) === first - 1)?.rowMetadata?.slice(0, last - first + 1);
    if (!read || read.length < last - first + 1) return [`${tab} rows ${first}-${last}: the read did not say whether they are shown`];
    return read.some((row) => row.hiddenByUser) ? [`${tab} rows ${first}-${last} are still hidden`] : [];
  });
}

/**
 * Reads a client file back after a write and checks it: everything `clientFileMeta` checks (one metadata read); its
 * protection as `protection` says (`{ owner }` when the write set it: exactly as `protectionProblems` checks it, with
 * that account as the only editor; "loose" for a conversion, which leaves the hand-made locks: only that every tab
 * has a rule that is not warning-only); no
 * error value is new compared with `baseline.errors` (from `errorCells`), and no `#REF!` appears at all; every
 * written cell holds what was written, plain values and formula text alike (see `writtenCellProblems`); and the rows
 * the write was to show (`shownRows`) are shown (see `hiddenRowProblems`); and whatever `more` finds in the same
 * metadata read (Update sheet checks its change highlight there, so the read-back costs no extra read).
 * `baseline.from` names where the baseline came from, for the message. Sharing is not checked here. The managed
 * formula cells are not checked apart from that: the app writes all of them (callers make sure of it with
 * `assertManagedFormulasComplete`), so the comparison covers them.
 */
export async function checkClientFile(
  api: GoogleApi,
  id: string,
  writes: ClientFileWrites,
  baseline: { errors: Set<string>; from: string },
  protection: { owner: string } | "loose",
  shownRows: readonly RowSpan[] = [],
  more: (meta: ClientFileMeta) => string[] = () => [],
): Promise<string[]> {
  const meta = await clientFileMeta(api, id);
  const problems = [...meta.problems, ...(protection === "loose" ? someProtectionProblems(meta.protection) : protectionProblems(meta.protection, protection.owner)), ...more(meta)];

  for (const key of await errorCells(api, id, meta.titles)) if (!baseline.errors.has(key) || key.endsWith("=#REF!")) problems.push(`${key} shows an error value ${baseline.from} did not (or a lost reference)`);

  problems.push(...(await writtenCellProblems(api, id, writes)));
  problems.push(...(await hiddenRowProblems(api, id, shownRows)));
  return problems;
}

/**
 * Data validation, conditional formats and named ranges that point at a missing tab, the Food Menu or a lost
 * reference (see `referenceProblems`). One `spreadsheets.get` whose field mask returns rules, not cell values.
 */
export async function referenceCheck(api: GoogleApi, id: string): Promise<string[]> {
  const meta = (await api("GET", `${SHEETS}/${id}?includeGridData=true&fields=${encodeURIComponent(REFERENCE_CHECK_FIELDS)}`)) as SheetFormulasMeta;
  return referenceProblems(meta);
}

/**
 * Reads a new draft back and checks it: everything `checkClientFile` checks (the nine client tabs and no Plan tab, and
 * the client protection exactly, with the draft's owner, read with `fileOwnerEmail`, as the only editor), with the prepared template's error values as the baseline; no rule or named range points at a missing tab or the Food Menu (`referenceCheck`); and
 * that the file is not shared beyond its owner and `allowedEmails` (the service account, if any, that the private
 * folder is shared with). The prepared template's own `#REF!` cells (the day tabs' Food Menu lookups) are no excuse:
 * a `#REF!` is refused wherever it shows, so the draft's values must have replaced every one of them.
 */
export async function verifyDraft(api: GoogleApi, id: string, writes: ClientFileWrites, preparedId: string, allowedEmails: readonly string[] = [], shownRows: readonly RowSpan[] = []): Promise<string[]> {
  const owner = await fileOwnerEmail(api, id);
  try {
    const problems = await checkClientFile(api, id, writes, { errors: await errorCells(api, preparedId), from: "the prepared template" }, { owner }, shownRows);
    problems.push(...(await referenceCheck(api, id)));

    problems.push(...(await sharingProblems(api, id, allowedEmails)));
    return problems;
  } catch (e) {
    return hideOwnerIn(e, owner);
  }
}

/**
 * Who a file is shared with beyond its owner and `allowedEmails` (the service account, if any, that the private
 * folder is shared with), one problem per permission; empty means it is private. A file in a shared folder inherits
 * the folder's sharing, so a fresh copy is checked too. The messages name the account, so do not print them where
 * a client's address must not show; their count is safe.
 */
export async function sharingProblems(api: GoogleApi, id: string, allowedEmails: readonly string[] = []): Promise<string[]> {
  const { permissions } = (await api("GET", `${DRIVE}/${id}/permissions?supportsAllDrives=true&fields=${encodeURIComponent("permissions(type,role,emailAddress)")}`)) as {
    permissions: { type: string; role: string; emailAddress?: string }[];
  };
  const problems: string[] = [];
  for (const p of permissions) {
    if (p.role === "owner") continue;
    if (p.type !== "user" || !p.emailAddress || !allowedEmails.includes(p.emailAddress)) problems.push(`the file is shared with ${p.emailAddress ?? p.type} (${p.role})`);
  }
  return problems;
}
