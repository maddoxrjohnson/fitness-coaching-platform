import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { PgTransaction } from "drizzle-orm/pg-core";
import type { Db } from "../../db/types";
import { auditLog, clients, sheetBackups } from "../../db/schema";
import { getClientDetail } from "../dashboard/queries";
import { CLIENT_TABS, type ClientFileWrites } from "./client-file";
import { COACHING_LOG_FIRST_ROW, COACHING_LOG_WEEKS } from "./client-formulas";
import { type ConversionInput, type SheetFormulasMeta, a1, conversionFindings, conversionInputFrom, validationReplaced } from "./convert-in-place";
import { batchGet, checkClientFile, copyFile, errorCells, lostReferenceFormulas, referenceCheck, sharingProblems } from "./draft";
import type { GoogleApi } from "./google-api-type";
import { printableError } from "./google-api";
import { clientFileWritesFor, folderOf } from "./make-draft";
import { COACHING_TAB, FOOD_MENU_TAB, type SheetsRequest, buildClientShapeRequests, cellIndex, quoted } from "./sheet-write";
import { type RowSpan, trainingRowsToShow } from "./training-cells";
import { oneSheetWritePerClient } from "./update-sheet";

/**
 * Converting a hand-built client sheet in place (see `convert-in-place.ts` for what the conversion does and what
 * blocks it). Order: database refusals before any Google sign-in; re-read the file and refuse on any blocker; back up
 * the whole Coaching tab, every cell the conversion writes and the dropdowns it removes (a `sheet_backups` row, saved
 * and committed on its own); one atomic `spreadsheets.batchUpdate`; read the file back; record the written plan
 * version, with an audit row naming the backup. The backup does not hold the Food
 * Menu tab, formatting (the links the cell writes set or clear included), or the Coaching tab's cell notes and dropdown rules: the sheet's Version history (File >
 * Version history) is the full restore.
 */

const SHEETS = "https://sheets.googleapis.com/v4/spreadsheets";
const DRIVE = "https://www.googleapis.com/drive/v3/files";

/**
 * The dry run's field mask: formulas, rules and the ranges charts, pivot tables and tables read.
 * `userEnteredValue.formulaValue` leaves typed values out, so no cell value is fetched (chart specs and table ranges
 * hold no cell values either).
 */
export const CONVERSION_FIELDS =
  "properties(timeZone,locale),namedRanges,sheets(properties(sheetId,title,hidden),protectedRanges(range,warningOnly),conditionalFormats,charts(chartId,spec),tables(tableId,range),data(startRow,startColumn,rowData.values(userEnteredValue.formulaValue,dataValidation,pivotTable.source)))";

const isEmpty = (v: unknown) => v === "" || v === null || v === undefined;

/** Coaching A18:A69, the week numbers: the only cell values the dry run reads. */
const WEEK_NUMBER_RANGE = `${quoted(COACHING_TAB)}!A${COACHING_LOG_FIRST_ROW}:A${COACHING_LOG_FIRST_ROW + COACHING_LOG_WEEKS - 1}`;

/**
 * Reads what the conversion's findings need, with two GETs: the file's formulas and rules (`CONVERSION_FIELDS`, no
 * cell values) and, when there is a Coaching tab, the week numbers in its A18:A69.
 */
export async function readConversionInput(api: GoogleApi, fileId: string, writes: ClientFileWrites): Promise<{ input: ConversionInput; meta: SheetFormulasMeta }> {
  const meta = (await api("GET", `${SHEETS}/${fileId}?includeGridData=true&fields=${encodeURIComponent(CONVERSION_FIELDS)}`)) as SheetFormulasMeta;
  const hasCoaching = (meta.sheets ?? []).some((s) => s.properties?.title === COACHING_TAB);
  const weekNumbers = hasCoaching ? (await batchGet(api, fileId, [WEEK_NUMBER_RANGE], "UNFORMATTED_VALUE"))[0].map((row) => row[0]) : [];
  return { input: conversionInputFrom(meta, writes, weekNumbers), meta };
}

/**
 * The one `spreadsheets.batchUpdate` that converts the file (`buildClientShapeRequests`): time zone and locale, the
 * day-tab dropdowns removed, every app write as its own typed `updateCells`, then Coaching and the Food Menu deleted.
 * `tabIds` maps the file's current tab titles to sheet ids. Refuses (throws) if the writes break the client-file
 * rules, leave a managed formula out, or a tab is missing.
 */
export const buildConversionRequests = (tabIds: Record<string, number>, writes: ClientFileWrites, shownRows: readonly RowSpan[] = []): SheetsRequest[] => buildClientShapeRequests(tabIds, writes, shownRows);

/**
 * What a backup holds: the whole Coaching tab and enough to put every written cell and every removed dropdown
 * back by hand. Not the Food Menu tab, formatting, or the Coaching tab's cell notes and dropdown rules; the sheet's
 * Version history is the full restore.
 */
export type ConversionBackup = {
  kind: "sheet-conversion-backup";
  /** 2: the conversion that deletes the Coaching tab (1, with no version field, renamed it to Plan and cleared ranges). */
  version: 2;
  clientId: string;
  fileId: string;
  takenAt: string;
  timeZone: string | null;
  locale: string | null;
  tabs: { title: string; sheetId: number; hidden: boolean }[];
  /** The whole Coaching tab, rows from A1 (trailing empty rows and cells left out, as Sheets returns them): what was typed (formulas as text) and the values shown. */
  coaching: { entered: unknown[][]; value: unknown[][] };
  /** By tab, then A1: what was typed (formulas as text) and the value shown in every cell the conversion writes. */
  cells: Record<string, Record<string, { entered: unknown; value: unknown }>>;
  /** By tab, then A1: the data-validation rule the conversion removes, as Sheets returned it. */
  validations: Record<string, Record<string, unknown>>;
};

/** The dropdowns the conversion removes (day-tab C/P), as the dry run's read returned them. */
function replacedValidations(meta: SheetFormulasMeta): ConversionBackup["validations"] {
  const out: ConversionBackup["validations"] = {};
  for (const s of meta.sheets ?? []) {
    const tab = s.properties?.title ?? "";
    for (const block of s.data ?? []) {
      (block.rowData ?? []).forEach((row, r) => (row.values ?? []).forEach((cell, c) => {
        const at = a1((block.startColumn ?? 0) + c, (block.startRow ?? 0) + r);
        if (cell.dataValidation && validationReplaced(tab, at)) (out[tab] ??= {})[at] = cell.dataValidation;
      }));
    }
  }
  return out;
}

/** Reads the whole Coaching tab and every written cell twice (as typed and as shown) and returns the backup and how many Coaching cells held content. */
async function takeBackup(api: GoogleApi, fileId: string, clientId: string, now: Date, read: { input: ConversionInput; meta: SheetFormulasMeta }, writes: ClientFileWrites): Promise<{ backup: ConversionBackup; coachingCells: number }> {
  const { input } = read;
  const spans = Object.entries(writes)
    .filter(([, cells]) => Object.keys(cells).length > 0)
    .map(([tab, cells]) => {
      const at = Object.keys(cells).map(cellIndex);
      const from = { column: Math.min(...at.map((c) => c.column)), row: Math.min(...at.map((c) => c.row)) };
      const to = { column: Math.max(...at.map((c) => c.column)), row: Math.max(...at.map((c) => c.row)) };
      return { tab, cells, from, to };
    });
  const ranges = [quoted(COACHING_TAB), ...spans.map((p) => `${quoted(p.tab)}!${a1(p.from.column, p.from.row)}:${a1(p.to.column, p.to.row)}`)];
  const entered = await batchGet(api, fileId, ranges, "FORMULA");
  const shown = await batchGet(api, fileId, ranges, "UNFORMATTED_VALUE");
  const cells: ConversionBackup["cells"] = {};
  spans.forEach((p, i) => {
    for (const address of Object.keys(p.cells)) {
      const { row, column } = cellIndex(address);
      // Sheets leaves out trailing empty rows and cells, so a missing one is empty.
      (cells[p.tab] ??= {})[address] = { entered: entered[i + 1]?.[row - p.from.row]?.[column - p.from.column] ?? "", value: shown[i + 1]?.[row - p.from.row]?.[column - p.from.column] ?? "" };
    }
  });
  return {
    backup: {
      kind: "sheet-conversion-backup",
      version: 2,
      clientId,
      fileId,
      takenAt: now.toISOString(),
      timeZone: input.timeZone,
      locale: input.locale,
      tabs: input.tabs.map(({ title, sheetId, hidden }) => ({ title, sheetId, hidden })),
      coaching: { entered: entered[0], value: shown[0] },
      cells,
      validations: replacedValidations(read.meta),
    },
    coachingCells: entered[0].flat().filter((v) => !isEmpty(v)).length,
  };
}

/** Saves a conversion's backup somewhere it outlives the conversion, and returns the id it is kept under. */
export type BackupWriter = (backup: ConversionBackup, now: Date) => Promise<string>;

/**
 * The backup writer the app and the script use: a new `sheet_backups` row (never over an old one), committed on its
 * own as soon as it is written, before the conversion sends anything to Google. Returns the row's id. `db` must be
 * the database itself, never a transaction handle: a row written inside an open transaction would commit (or roll
 * back) only with it, after the sheet was written, so this refuses one.
 */
export const dbBackupWriter = (db: Db): BackupWriter => {
  if (db instanceof PgTransaction) throw new Error("The conversion backup must be saved on the database, not inside a transaction, so it commits before the sheet is written.");
  return async (backup, now) => {
    const [row] = await db.insert(sheetBackups).values({ clientId: backup.clientId, kind: "convert", data: backup, createdAt: now }).returning({ id: sheetBackups.id });
    return row.id;
  };
};

export type ConvertResult =
  /** `coachingCells`: how many cells of the deleted Coaching tab held content (all of them are in the backup). */
  | { ok: true; fileId: string; planVersion: number; cellsWritten: number; coachingCells: number; backupId: string; message: string }
  /** `sheetChanged`: whether the sheet may have been converted (the batch was sent). */
  | { ok: false; sheetChanged: boolean; message: string; problems: string[]; backupId?: string };

/**
 * A problem as a script may print it: read-back mismatches quote the values read and written (foods, amounts), and
 * a wrong time zone or locale quotes it (a hint at where the client lives), so those parts are left out.
 */
export function printableProblem(problem: string): string {
  return problem
    .replace(/^(.*?![A-Z]+\d+) reads back [\s\S]*$/, "$1 does not read back as written")
    .replace(/^the file time zone is [\s\S]*$/, "the file time zone is not Etc/UTC")
    .replace(/^the file locale is [\s\S]*$/, "the file locale is not en_US");
}

const listed = (problems: string[]) => `${problems.length} problem${problems.length === 1 ? "" : "s"}: ${problems.slice(0, 3).join("; ")}`;
/** An error's text for a message: a failed query's parameters (a backup, a plan) are left out, and long ids replaced. */
const reason = (e: unknown) => printableError(e);

/** A call our side gave up on (`callSignal`'s timeout, or an abort): the request may still run at Google. */
export function isTimeout(e: unknown): boolean {
  for (let err = e as { name?: unknown; cause?: unknown } | undefined, i = 0; err && i < 3; err = err.cause as typeof err, i++) {
    if (err.name === "TimeoutError" || err.name === "AbortError") return true;
  }
  return false;
}

/** Whether a file's tabs are an app-made client file's: every client tab, and no Coaching or Food Menu tab. */
export const isConvertedFile = (titles: readonly string[]): boolean => !titles.includes(COACHING_TAB) && !titles.includes(FOOD_MENU_TAB) && CLIENT_TABS.every((t) => titles.includes(t));

/**
 * The error values the file shows now (by tab and cell, as `errorCells` gives them), and among them the lost
 * references on a tab that stays, which the conversion refuses: they would still be there afterwards (one on a deleted
 * tab goes with it). The dry run shows the same refusal as the conversion this way.
 */
export async function lostReferencesShowing(api: GoogleApi, fileId: string, titles: readonly string[]): Promise<{ baseline: Set<string>; lost: string[] }> {
  const baseline = await errorCells(api, fileId, [...titles]);
  const lost = [...baseline].filter((key) => key.endsWith("=#REF!") && !key.startsWith(`${COACHING_TAB}!`) && !key.startsWith(`${FOOD_MENU_TAB}!`)).map((key) => `${key} already shows a lost reference`);
  return { baseline, lost };
}

type Ready = { read: { input: ConversionInput; meta: SheetFormulasMeta }; requests: SheetsRequest[]; baseline: Set<string> };

/**
 * Everything before the write, for the in-place conversion and the trial on a copy alike: reads the file as the dry
 * run does and refuses a file already converted, any blocker, or a lost reference already showing on a tab that
 * stays; otherwise returns the batch to send and the error values to hold the read-back against. Writes nothing.
 */
async function prepareConversion(api: GoogleApi, fileId: string, writes: ClientFileWrites, shownRows: readonly RowSpan[]): Promise<({ ok: true } & Ready) | { ok: false; message: string; problems: string[] }> {
  const read = await readConversionInput(api, fileId, writes);
  const { input } = read;
  const titles = input.tabs.map((t) => t.title);
  if (isConvertedFile(titles)) {
    return { ok: false, message: "The sheet is already converted (it has no Coaching or Food Menu tab), so nothing was written. Use Update sheet in the app for it.", problems: [] };
  }
  const { blockers } = conversionFindings(input);
  if (blockers.length > 0) return { ok: false, message: `The sheet cannot be converted as it is, so nothing was written (${listed(blockers)}).`, problems: blockers };
  const requests = buildConversionRequests(Object.fromEntries(input.tabs.map((t) => [t.title, t.sheetId])), writes, shownRows);
  const { baseline, lost } = await lostReferencesShowing(api, fileId, titles);
  if (lost.length > 0) return { ok: false, message: `The sheet already shows a lost reference, so nothing was written (${listed(lost)}).`, problems: lost };
  return { ok: true, read, requests, baseline };
}

/** The read-back after the batch: the file as Update sheet checks it, the rules and named ranges, and no formula left with a lost reference. */
async function readBackProblems(api: GoogleApi, fileId: string, writes: ClientFileWrites, baseline: Set<string>, shownRows: readonly RowSpan[]): Promise<string[]> {
  return [
    ...(await checkClientFile(api, fileId, writes, { errors: baseline, from: "the sheet before the conversion" }, "loose", shownRows)),
    ...(await referenceCheck(api, fileId)),
    ...(await lostReferenceFormulas(api, fileId, CLIENT_TABS)),
  ];
}

/**
 * Converts the client's linked, hand-built sheet in place into an app-made client file (the latest saved plan
 * written as values on the day tabs and inside the formulas the app manages, the Food Menu dropdowns removed, the
 * Coaching and Food Menu tabs deleted) so Update sheet can write to it from then on. Never copies or shares the
 * file and never changes its locks. Before any write it re-runs the dry run's checks (refusing on any blocker or a
 * file already converted) and saves a backup of the whole Coaching tab and every cell it writes with
 * `opts.saveBackup` (`dbBackupWriter`); the write is one batch, which Google applies all or none. Afterwards it reads the file back as
 * Update sheet does, plus the rule and named-range check and a look for formulas left with a lost reference, and
 * records the written plan version only if that passes and the client still points at this file. Shares Update
 * sheet's one-at-a-time guard.
 */
export async function convertClientSheet(db: Db, connect: () => Promise<GoogleApi>, clientId: string, now: Date, opts: { saveBackup: BackupWriter }): Promise<ConvertResult> {
  const busy: ConvertResult = { ok: false, sheetChanged: false, message: "A sheet write for this client is already running.", problems: [] };
  return oneSheetWritePerClient(clientId, busy, () => convert(db, connect, clientId, now, opts));
}

async function convert(db: Db, connect: () => Promise<GoogleApi>, clientId: string, now: Date, opts: { saveBackup: BackupWriter }): Promise<ConvertResult> {
  const refuse = (message: string, problems: string[] = []): ConvertResult => ({ ok: false, sheetChanged: false, message, problems });

  const detail = await getClientDetail(db, clientId, now);
  if (!detail) return refuse("That client no longer exists.");
  const [row] = await db.select({ sheetFileId: clients.sheetFileId, startDate: clients.startDate, showDate: clients.showDate, displayName: clients.displayName, email: clients.email, phone: clients.phone }).from(clients).where(eq(clients.id, clientId)).limit(1);
  const fileId = row?.sheetFileId;
  if (!fileId) return refuse("This client has no linked sheet to convert.");
  if (!detail.plan || detail.planVersion === null) return refuse("Save a plan first; the converted sheet is written from it.");
  const planVersion = detail.planVersion;

  // As the dry run and Update sheet do: the latest saved plan, the client's schedule, start date and show date.
  const writes = await clientFileWritesFor(db, detail.plan, { ...detail.schedule, startDate: row.startDate ?? null, showDate: row.showDate ?? null, contact: { name: row.displayName, email: row.email ?? null, phone: row.phone ?? null } }, now);
  // Rows a programme managed by the app needs shown; none for a hand-built programme, which the conversion leaves alone.
  const shownRows = trainingRowsToShow(detail.plan);

  // Outside the try below, so an expired sign-in reaches the caller as itself.
  const api = await connect();

  let requests: SheetsRequest[];
  let baseline: Set<string>;
  let taken: { backup: ConversionBackup; coachingCells: number };
  try {
    const ready = await prepareConversion(api, fileId, writes, shownRows);
    if (!ready.ok) return refuse(ready.message, ready.problems);
    ({ requests, baseline } = ready);
    taken = await takeBackup(api, fileId, clientId, now, ready.read, writes);
  } catch (e) {
    return refuse(`The sheet could not be read, so nothing was written (${reason(e)}).`);
  }

  // The backup is saved, and with the DB writer committed, before anything is sent to Google, not in the transaction
  // that records the conversion below: that one runs after Google has applied the batch, and if it failed, a backup
  // written inside it would be rolled back with it, leaving a converted sheet whose Coaching tab is gone with no copy.
  // Saved first, a failure here refuses with the sheet untouched, and a failure after the batch (the request, the
  // read-back or the recording) still leaves the backup, which every message from then on names. A backup whose
  // conversion never happened is only a spare copy; the `sheet.convert` audit row names the one that was used.
  let backupId: string;
  try {
    backupId = await opts.saveBackup(taken.backup, now);
  } catch (e) {
    return refuse(`The backup could not be saved, so nothing was written to the sheet (${reason(e)}).`);
  }

  const cellsWritten = Object.values(writes).reduce((n, cells) => n + Object.keys(cells).length, 0);
  const restore = `The backup is saved in the app as sheet backup ${backupId} (Version history in the sheet is the full restore).`;
  // Past this point the sheet may be converted, so every message says so and names the backup.
  try {
    await api("POST", `${SHEETS}/${fileId}:batchUpdate`, { requests });
  } catch (e) {
    // Our own time limit ends only our wait (`callSignal`): Google may still apply the batch after it.
    if (isTimeout(e)) {
      return {
        ok: false,
        sheetChanged: true,
        backupId,
        problems: [],
        message: `The conversion request timed out, so Google may still have applied it. Press Check: if it says the sheet is already converted, press Update sheet to record it; otherwise nothing changed and you can try again. ${restore} Nothing was recorded.`,
      };
    }
    return {
      ok: false,
      sheetChanged: true,
      backupId,
      problems: [],
      message: `The conversion request failed (${reason(e)}). Google applies it all or not at all, so the sheet is most likely unchanged, but open it to check. ${restore} Nothing was recorded.`,
    };
  }
  try {
    const problems = await readBackProblems(api, fileId, writes, baseline, shownRows);
    if (problems.length > 0) {
      return { ok: false, sheetChanged: true, backupId, problems, message: `The sheet was converted but did not pass its read-back check (${listed(problems)}). ${restore} Nothing was recorded.` };
    }
  } catch (e) {
    return { ok: false, sheetChanged: true, backupId, problems: [], message: `The sheet was converted but could not be read back (${reason(e)}). ${restore} Nothing was recorded.` };
  }

  // Record only if the client still points at the file just converted.
  let recorded: boolean;
  try {
    recorded = await db.transaction(async (tx) => {
      const rows = await tx
        .update(clients)
        .set({ sheetPlanVersion: planVersion, sheetWrittenAt: now, updatedAt: now })
        .where(and(eq(clients.id, clientId), eq(clients.sheetFileId, fileId)))
        .returning({ id: clients.id });
      if (rows.length > 0) {
        await tx.insert(auditLog).values({ action: "sheet.convert", entity: "client", entityId: clientId, meta: { planVersion, cellsWritten, coachingCells: taken.coachingCells, backupId } });
      }
      return rows.length > 0;
    });
  } catch (e) {
    return {
      ok: false,
      sheetChanged: true,
      backupId,
      problems: [],
      message: `The sheet is converted and shows plan v${planVersion}, but the app could not record that (${reason(e)}). ${restore} Press Update sheet in the app to record the version.`,
    };
  }
  if (!recorded) {
    return { ok: false, sheetChanged: true, backupId, problems: [], message: `The sheet was converted, but the client's linked sheet changed while this ran, so nothing was recorded. ${restore}` };
  }
  return {
    ok: true,
    fileId,
    planVersion,
    cellsWritten,
    coachingCells: taken.coachingCells,
    backupId,
    message: `Sheet converted and written with plan v${planVersion}: ${cellsWritten} cells written, the Coaching tab (${taken.coachingCells} cells with content, all in the backup) and the Food Menu deleted. ${restore}`,
  };
}

export type CopyResult =
  /** The copy is converted and passed its read-back; it is kept for the coach to look at, then trash. */
  | { ok: true; copyId: string; name: string; cellsWritten: number; message: string }
  /**
   * `kept`: the copy still exists in the private folder under `name` (`copyId` is then set), to look at or delete by
   * hand. `batchSent`: the conversion was sent to the copy (false: it was refused first, and is kept only if it could
   * not be deleted). `foundPrivate`: the copy's sharing was read and it is shared with nobody it should not be; when
   * false, a copy that is kept may be shared and should be deleted at once.
   */
  | { ok: false; kept: boolean; batchSent: boolean; foundPrivate: boolean; copyId?: string; name?: string; message: string; problems: string[] };

/**
 * A trial of the conversion that never touches the client's sheet or the database: copies the linked sheet into
 * `opts.folderId` (the private coaching folder) under a name that does not hold the client's, checks the copy is
 * shared with nobody beyond its owner and `opts.allowedEmails` (a copy takes on its folder's sharing, not the
 * original's), and converts the copy exactly as `convertClientSheet` would convert the original: the same checks
 * before the write, the same one batch, the same read-back. No backup is saved (the original is untouched) and
 * nothing is recorded. A copy refused before the batch is deleted; once the batch has been sent the copy is kept,
 * passed or not, so the coach can open every tab, and is his to trash afterwards. The original is only read
 * (`files.copy`), never written. Problems hold addresses and counts, not who a file is shared with.
 */
export async function convertSheetCopy(db: Db, connect: () => Promise<GoogleApi>, clientId: string, now: Date, opts: { folderId: string; allowedEmails?: readonly string[] }): Promise<CopyResult> {
  const refuse = (message: string, problems: string[] = []): CopyResult => ({ ok: false, kept: false, batchSent: false, foundPrivate: false, message, problems });

  const detail = await getClientDetail(db, clientId, now);
  if (!detail) return refuse("That client no longer exists.");
  const [row] = await db.select({ sheetFileId: clients.sheetFileId, startDate: clients.startDate, showDate: clients.showDate, displayName: clients.displayName, email: clients.email, phone: clients.phone }).from(clients).where(eq(clients.id, clientId)).limit(1);
  const fileId = row?.sheetFileId;
  if (!fileId) return refuse("This client has no linked sheet to copy.");
  if (!detail.plan || detail.planVersion === null) return refuse("Save a plan first; the converted copy is written from it.");
  const writes = await clientFileWritesFor(db, detail.plan, { ...detail.schedule, startDate: row.startDate ?? null, showDate: row.showDate ?? null, contact: { name: row.displayName, email: row.email ?? null, phone: row.phone ?? null } }, now);
  // Rows a programme managed by the app needs shown; none for a hand-built programme, which the conversion leaves alone.
  const shownRows = trainingRowsToShow(detail.plan);

  // Outside the try below, so an expired sign-in reaches the caller as itself.
  const api = await connect();

  // Unique per attempt, and without the client's name: it is printed.
  const name = `CONVERSION TRIAL COPY (delete me) ${now.toISOString().slice(0, 10)} ${randomUUID().slice(0, 4)}`;
  let copyId: string;
  try {
    copyId = await copyFile(api, fileId, opts.folderId, name);
  } catch (e) {
    return refuse(`The sheet could not be copied, so nothing was made or written (${reason(e)}).`);
  }
  let foundPrivate = false;
  const discard = async (why: string, problems: string[] = []): Promise<CopyResult> => {
    try {
      await api("DELETE", `${DRIVE}/${copyId}?supportsAllDrives=true`);
    } catch {
      const warn = foundPrivate ? "" : " It may be shared, so do that now.";
      return { ok: false, kept: true, batchSent: false, foundPrivate, copyId, name, problems, message: `${why} The copy could not be deleted; delete the file named "${name}" in the private Drive folder by hand.${warn}` };
    }
    return { ok: false, kept: false, batchSent: false, foundPrivate, problems, message: `${why} The copy was deleted.` };
  };

  let ready: { ok: true } & Ready;
  try {
    const shared = await sharingProblems(api, copyId, opts.allowedEmails ?? []);
    if (shared.length > 0) return await discard(`The copy is shared with ${shared.length} account${shared.length === 1 ? "" : "s"} beyond its owner (the folder it sits in is shared), so it was not converted.`);
    foundPrivate = true;
    const prepared = await prepareConversion(api, copyId, writes, shownRows);
    if (!prepared.ok) return await discard(`The copy was not converted: ${prepared.message}`, prepared.problems);
    ready = prepared;
  } catch (e) {
    return discard(`The copy could not be read, so it was not converted (${reason(e)}).`);
  }

  const kept = `The copy is kept in the private Drive folder as "${name}"; trash it when you have looked.`;
  try {
    await api("POST", `${SHEETS}/${copyId}:batchUpdate`, { requests: ready.requests });
  } catch (e) {
    return { ok: false, kept: true, batchSent: true, foundPrivate: true, copyId, name, problems: [], message: `The conversion request for the copy failed (${reason(e)}). Google applies it all or not at all, so the copy is most likely unchanged. ${kept}` };
  }
  try {
    const problems = await readBackProblems(api, copyId, writes, ready.baseline, shownRows);
    if (problems.length > 0) return { ok: false, kept: true, batchSent: true, foundPrivate: true, copyId, name, problems, message: `The copy was converted but did not pass its read-back check (${listed(problems)}). ${kept}` };
  } catch (e) {
    return { ok: false, kept: true, batchSent: true, foundPrivate: true, copyId, name, problems: [], message: `The copy was converted but could not be read back (${reason(e)}). ${kept}` };
  }
  const cellsWritten = Object.values(writes).reduce((n, cells) => n + Object.keys(cells).length, 0);
  return { ok: true, copyId, name, cellsWritten, message: `The copy was converted with plan v${detail.planVersion} and passed its read-back: ${cellsWritten} cells written. The client's own sheet was not touched and nothing was recorded. ${kept}` };
}

/** The private coaching folder a trial copy goes into: wherever the prepared template sits, as drafts do. */
export const trialCopyFolder = (api: GoogleApi, preparedId: string): Promise<string> => folderOf(api, preparedId);
