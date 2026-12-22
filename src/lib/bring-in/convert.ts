import type { Db } from "../../db/types";
import { clientFileWritesFor, clientForSheet, setupCellsLeftOut } from "../sheets/client-writes";
import { convertClientSheet, convertSheetCopy, dbBackupWriter, isConvertedFile, lostReferencesShowing, printableProblem, readConversionInput, trialCopyFolder } from "../sheets/convert-apply";
import { conversionFindings } from "../sheets/convert-in-place";
import type { GoogleApi } from "../sheets/google-api-type";
import type { GoogleSettings } from "../sheets/google-api";
import type { BringInState } from "./state";
import { type Connect, Report, type StepResult, linkedClient, outOfTurn, refused } from "./step-shared";

const ALREADY_CONVERTED = "This sheet is already converted; press Update sheet.";
const BLOCKED = "Not converting while there are blockers; nothing was written.";
const IMPORT_HISTORY_FIRST = "Import the coaching history first: converting deletes the Coaching tab it is read from.";

/** What converting needs from the database: the latest plan's writes, before any Google sign-in. */
async function conversionSetup(db: Db, clientId: string, now: Date) {
  const found = await linkedClient(db, clientId);
  if (!found.ok) return { ok: false as const, message: found.message };
  // The latest saved plan, the client's schedule, start date, show date and contact details.
  const loaded = await clientForSheet(db, clientId, now);
  const plan = loaded?.detail.plan;
  if (!plan || loaded.detail.planVersion === null) return { ok: false as const, message: "This client has no saved plan." };
  const { setup } = loaded;
  const writes = await clientFileWritesFor(db, plan, setup, now);
  return { ok: true as const, fileId: found.fileId, planVersion: loaded.detail.planVersion, setup, writes };
}

/**
 * What converting would do and what stops it: two GETs, nothing written; the blockers are the report's problems.
 * `converted` when the file is an app-made client file already (a conversion whose recording failed after Google applied
 * it, say): then there is no report, and the caller says so instead of listing blockers.
 */
async function conversionReport(api: GoogleApi, prep: Extract<Awaited<ReturnType<typeof conversionSetup>>, { ok: true }>, now: Date): Promise<{ r: Report; converted: boolean; titles: string[] }> {
  const r = new Report();
  const { input } = await readConversionInput(api, prep.fileId, prep.writes);
  const titles = input.tabs.map((t) => t.title);
  if (isConvertedFile(titles)) return { r, converted: true, titles };
  const { blockers, warnings, summary } = conversionFindings(input);
  warnings.push(...setupCellsLeftOut(prep.setup, now));
  const set = (already: boolean, to: string) => (already ? `already ${to}` : `not ${to}, will be set to ${to}`);
  Object.assign(r.counts, {
    planVersion: prep.planVersion,
    tabs: summary.tabs,
    formulas: summary.formulas,
    foodMenuFormulas: summary.foodMenuFormulas,
    foodMenuFormulasReplaced: summary.foodMenuFormulasReplaced,
    coachingReaders: summary.coachingReaders,
    coachingReadersReplaced: summary.coachingReadersReplaced,
    writtenCells: summary.writtenCells,
    formulasOverwritten: summary.formulasOverwritten,
    blockers: blockers.length,
    warnings: warnings.length,
  });
  r.line(`plan version: ${prep.planVersion}; tabs: ${summary.tabs}; file time zone: ${set(summary.timeZoneIsUtc, "Etc/UTC")}; locale: ${set(summary.localeIsEnUs, "en_US")}`);
  r.line(`formulas on the tabs that stay: ${summary.formulas}`);
  r.line(`  reading the Food Menu: ${summary.foodMenuFormulas} (${summary.foodMenuFormulasReplaced} written over by the conversion)`);
  r.line(`  reading Coaching: ${summary.coachingReaders} (${summary.coachingReadersReplaced} written over by the conversion)`);
  r.line(`cells the app writes: ${summary.writtenCells}, of which ${summary.formulasOverwritten} hold a formula now`);
  r.line(`blockers: ${blockers.length}`);
  r.line(`warnings: ${warnings.length}`);
  r.problems.push(...blockers);
  r.warnings.push(...warnings);
  return { r, converted: false, titles };
}

/**
 * Says what converting the linked, hand-built sheet in place would do and what would block it or make Update sheet
 * refuse the file afterwards. Reads only: two GETs, no cell values.
 */
export async function convertCheck(db: Db, connect: Connect, clientId: string, now: Date): Promise<StepResult> {
  // It may run before the history is imported, for information, but then says the conversion must wait for it.
  let historyImported = false;
  const turn = await outOfTurn(db, clientId, (s) => {
    historyImported = s.historyImported.done;
    return s.converted.done ? ALREADY_CONVERTED : null;
  });
  if (turn) return refused(turn);
  const prep = await conversionSetup(db, clientId, now);
  if (!prep.ok) return refused(prep.message);
  const api = await connect();
  const { r, converted, titles } = await conversionReport(api, prep, now);
  if (converted) return r.refuse(ALREADY_CONVERTED);
  if (r.problems.length > 0) return r.done(false, "The sheet cannot be converted while there are blockers. Nothing was written.");
  // As the conversion itself refuses (`prepareConversion`), so a clean check is one the conversion accepts.
  const { lost } = await lostReferencesShowing(api, prep.fileId, titles);
  if (lost.length > 0) {
    r.problems.push(...lost);
    return r.done(false, "The sheet already shows a lost reference, so it cannot be converted. Nothing was written.");
  }
  if (!historyImported) return r.refuse(IMPORT_HISTORY_FIRST);
  return r.done(true, "Nothing blocks the conversion. Nothing was written.");
}

/** The refusal for a trial copy or the conversion out of turn: before the history import, or once converted. */
const convertTurn = (s: BringInState) => (s.converted.done ? ALREADY_CONVERTED : !s.historyImported.done ? IMPORT_HISTORY_FIRST : null);

export type TrialCopyResult = StepResult & {
  /** The copy left in the private folder for the coach to open and then trash, when one is kept. */
  copy: { name: string; url: string; private: boolean } | null;
};

/**
 * The conversion tried on a private copy: the check first, then, with no blockers, `convertSheetCopy` into the private
 * coaching folder (where the prepared template sits). The client's sheet is only read and nothing is recorded or backed
 * up. A copy refused before its write is deleted; one converted is kept, with its link, for the coach to open every tab
 * and then trash.
 */
export async function convertTrialCopy(db: Db, connect: () => Promise<GoogleSettings>, clientId: string, now: Date): Promise<TrialCopyResult> {
  const noCopy = (result: StepResult): TrialCopyResult => ({ ...result, copy: null });
  const turn = await outOfTurn(db, clientId, convertTurn);
  if (turn) return noCopy(refused(turn));
  const prep = await conversionSetup(db, clientId, now);
  if (!prep.ok) return noCopy(refused(prep.message));
  const settings = await connect();
  const api = settings.api;
  const { r, converted } = await conversionReport(api, prep, now);
  if (converted) return noCopy(r.refuse(ALREADY_CONVERTED));
  if (r.problems.length > 0) return noCopy(r.done(false, BLOCKED));

  const trial = await convertSheetCopy(db, async () => api, clientId, now, { folderId: await trialCopyFolder(api, settings.preparedId), allowedEmails: settings.allowedEmails });
  if (trial.ok) r.counts.cellsWritten = trial.cellsWritten;
  else {
    r.problems.push(...(trial.problems.length > 0 ? trial.problems.map(printableProblem) : [printableProblem(trial.message)]));
    r.line(`problems: ${trial.problems.length}`);
  }
  const copy = trial.copyId && trial.name ? { name: trial.name, url: `https://docs.google.com/spreadsheets/d/${trial.copyId}/edit`, private: trial.ok || trial.foundPrivate } : null;
  if (copy) r.line(`copy: "${copy.name}" in the private Drive folder, ${copy.private ? "not shared; trash it when you have looked" : "IT MAY BE SHARED: delete it now"}`);
  const outcome = trial.ok
    ? `Copy converted and read back: cells written: ${trial.cellsWritten}.`
    : trial.batchSent
      ? "The copy did not convert cleanly and is kept."
      : trial.kept
        ? "Refused before any write, but the copy could not be deleted."
        : "Refused; no copy is left.";
  return { ...r.done(trial.ok, `${outcome} Nothing was written to the client's sheet or recorded.`), copy };
}

type ApplyResult = StepResult & { backupId: string | null; sheetChanged: boolean };

const BACKUP_HOLDS = "the Coaching tab's values and formulas, the cells written and the dropdowns removed; not its notes or dropdowns, the Food Menu or formatting: the sheet's Version history is the full restore";

/**
 * Converts the linked sheet in place: the check, then, with no blockers, `convertClientSheet`, which checks again, saves
 * the backup in the database (`dbBackupWriter`), sends one batch, reads the file back and records the plan version. Once
 * it is done, Update sheet writes to the file.
 *
 * `db` must be the database itself, never a transaction handle: the backup row has to commit before the batch is sent,
 * so that a failure after Google applied it cannot roll the backup back (`dbBackupWriter` throws for a transaction).
 */
export async function convertApply(db: Db, connect: Connect, clientId: string, now: Date): Promise<ApplyResult> {
  const saveBackup = dbBackupWriter(db);
  const untouched = (result: StepResult): ApplyResult => ({ ...result, backupId: null, sheetChanged: false });
  const turn = await outOfTurn(db, clientId, convertTurn);
  if (turn) return untouched(refused(turn));
  const prep = await conversionSetup(db, clientId, now);
  if (!prep.ok) return untouched(refused(prep.message));
  const api = await connect();
  const { r, converted } = await conversionReport(api, prep, now);
  if (converted) return untouched(r.refuse(ALREADY_CONVERTED));
  if (r.problems.length > 0) return untouched(r.done(false, BLOCKED));

  const result = await convertClientSheet(db, async () => api, clientId, now, { saveBackup });
  const backupId = result.backupId ?? null;
  if (backupId) r.line(`backup: sheet backup ${backupId} in the database (${BACKUP_HOLDS})`);
  if (result.ok) {
    Object.assign(r.counts, { planVersion: result.planVersion, cellsWritten: result.cellsWritten, coachingCells: result.coachingCells });
    r.line(`converted: plan version ${result.planVersion}; cells written: ${result.cellsWritten}; Coaching cells with content (deleted with the tab, all in the backup): ${result.coachingCells}`);
    return { ...r.done(true, printableProblem(result.message)), backupId, sheetChanged: true };
  }
  // As the script printed it: the problems one by one, or the message when there are none (it may quote a time zone
  // or locale mid-sentence, which `printableProblem` cannot take out of a whole message, so it is never the outcome).
  r.problems.push(...(result.problems.length > 0 ? result.problems.map(printableProblem) : [printableProblem(result.message)]));
  const outcome = result.sheetChanged ? "The conversion was sent but did not finish cleanly; nothing was recorded." : "Refused; nothing was written.";
  const kept = backupId ? ` The backup is sheet backup ${backupId} in the database; the sheet's Version history is the full restore.` : "";
  return { ...r.done(false, `${outcome}${kept}`), backupId, sheetChanged: result.sheetChanged };
}
