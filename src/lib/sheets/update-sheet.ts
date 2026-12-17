import { and, eq } from "drizzle-orm";
import type { Db } from "../../db/types";
import { auditLog, clients } from "../../db/schema";
import { getClientDetail } from "../dashboard/queries";
import { type ClientFileMeta, MANAGED_CELL_PROBLEM, checkClientFile, clientFileMeta, errorCells, fileStateProblems } from "./draft";
import type { GoogleApi } from "./google-api-type";
import { redact } from "./google-api";
import { DAY_TAB } from "./day-tab-cells";
import { type ConditionalFormatRule, changedFoodRows, highlightProblems, highlightRequests } from "./highlight";
import { highlightBaseline } from "./highlight-baseline";
import { clientFileWritesFor, setupCellsLeftOut } from "./make-draft";
import { NotFileOwner, fileOwnerEmail, protectionRequests, withoutOwner } from "./protection";
import { type SheetsRequest, assertClientFileWrites, assertManagedFormulasComplete, buildCellWrites } from "./sheet-write";
import { trainingRowsToShow } from "./training-cells";
import { checkinLocalDate } from "./tracker-store";

export type UpdateResult = { ok: true; fileId: string; planVersion: number; message: string } | { ok: false; message: string };

const SHEETS = "https://sheets.googleapis.com/v4/spreadsheets";

/** A client-local date ("2026-12-05") as "5 Dec". */
const dayLabel = (date: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short" }).format(new Date(`${date}T12:00:00Z`));

const listed = (problems: string[]) => `${problems.length} problem${problems.length === 1 ? "" : "s"}: ${problems.slice(0, 3).join("; ")}`;

/**
 * Clients with a sheet write (an update or a conversion) running, in this process's memory only, like the sign-in
 * rate limits. It stops a double press, or an update and a conversion, within one process. It does not see another
 * process: a script run in a terminal (such as the conversion script) and the server, or two server instances, can
 * still write the same sheet at once.
 */
const running = new Set<string>();

/** Runs `run` unless a sheet write for this client is already running, in which case it returns `busy` at once. */
export async function oneSheetWritePerClient<T>(clientId: string, busy: T, run: () => Promise<T>): Promise<T> {
  if (running.has(clientId)) return busy;
  running.add(clientId);
  try {
    return await run();
  } finally {
    running.delete(clientId);
  }
}

/**
 * Writes the client's latest saved plan, and their current setup (check-in day, start date, show date, time-zone
 * shift), into the sheet already made for them, in place. The app's database is the truth and the sheet is a view of
 * it, so this only pushes values and the formulas the app manages: it never copies, deletes or trashes the file and
 * never touches its sharing (the coach may have shared it by now, and the client's Daily Tracker and Logbook entries
 * live in it). `connect` signs in to Google and is called only once the database says there is something to write.
 * Before writing it checks everything about the file that can be known without writing (see `fileStateProblems`: the
 * nine client tabs and no other, time zone, locale and a formula in every managed cell; and no `#REF!` already
 * showing), so it cannot write into some other sheet. That reads the file's metadata once, then the file's owner
 * (`fileOwnerEmail`, refused unless it is the coaching account). Protection is not a reason to refuse: the write sets
 * it. The write is one batch, which Google applies all or not at all: the cell writes, then each client tab's
 * protection where it differs from the app's (`protectionRequests`: one coach-only rule per tab with only the
 * client's input cells open; none when the tab already matches), then each day tab's change highlight
 * (`highlightRequests`: the food rows that differ from the plan the sheet showed at the client's latest check-in, see
 * `highlightBaseline`). After writing it reads the file back, values, formulas, the exact protection and the
 * highlight rules (errors already in the file before the write are not held against it). The
 * written version and time are recorded only if the check passes and the client still points at this file.
 */
export async function updateClientSheet(db: Db, connect: () => Promise<GoogleApi>, clientId: string, now: Date): Promise<UpdateResult> {
  return oneSheetWritePerClient(clientId, { ok: false, message: "A sheet write for this client is already running." }, () => update(db, connect, clientId, now));
}

async function update(db: Db, connect: () => Promise<GoogleApi>, clientId: string, now: Date): Promise<UpdateResult> {
  const detail = await getClientDetail(db, clientId, now);
  if (!detail) return { ok: false, message: "That client no longer exists." };
  const [row] = await db.select({ sheetFileId: clients.sheetFileId, startDate: clients.startDate, showDate: clients.showDate, displayName: clients.displayName, email: clients.email, phone: clients.phone }).from(clients).where(eq(clients.id, clientId)).limit(1);
  const fileId = row?.sheetFileId;
  if (!fileId) return { ok: false, message: "This client has no sheet yet. Make the draft first." };
  if (!detail.plan || detail.planVersion === null) return { ok: false, message: "Save a plan first; the sheet is written from it." };
  const planVersion = detail.planVersion;

  const setup = { ...detail.schedule, startDate: row.startDate ?? null, showDate: row.showDate ?? null, contact: { name: row.displayName, email: row.email ?? null, phone: row.phone ?? null } };
  const writes = await clientFileWritesFor(db, detail.plan, setup, now);
  // Refuses writes to coach-only tabs or cells the app may not fill, before anything is sent. `buildCellWrites` checks
  // again below; this call stays so that a bad write is refused before any Google sign-in.
  assertClientFileWrites(writes);
  // The read-back compares only the cells that are written, so a managed formula cell left out of the writes would keep
  // its old formula unseen. Refused here too, before any Google sign-in.
  assertManagedFormulasComplete(writes);
  // Rows the programme needs shown (the template hides the weekend blocks); none for a hand-built programme.
  const shownRows = trainingRowsToShow(detail.plan);
  // The food rows changed since the plan the sheet showed at the client's latest check-in; none without that plan, so
  // the old highlight is cleared.
  const base = await highlightBaseline(db, clientId);
  const changed = "none" in base ? { high: [], low: [], refeed: [] } : changedFoodRows(base.plan, detail.plan);
  const highlightRows = Object.values(changed).reduce((sum, rows) => sum + rows.length, 0);

  // Outside the try below, so an expired sign-in reaches the caller as itself.
  const api = await connect();

  // A managed formula cell that was cleared or typed over refuses every update until it holds a formula again, and
  // the app cannot put it back without writing to a file that failed its checks; Version history is the way out.
  const restore = (problems: string[]) =>
    problems.some((p) => p.includes(MANAGED_CELL_PROBLEM)) ? " Restore the cell from Version history (File > Version history in the sheet), then press Update sheet again." : "";
  const refused = (problems: string[]): UpdateResult => ({ ok: false, message: `The linked sheet failed its checks, so nothing was written (${listed(problems)}).${restore(problems)}` });
  let baseline: Set<string>;
  let requests: SheetsRequest[];
  // Empty until read; `withoutOwner` leaves a message alone then.
  let owner = "";
  let protectionTabs: number;
  let rulesBefore: Record<string, ConditionalFormatRule[]>;
  // Google's error about a protection request can echo the editor, the owner's address; no message may show it.
  // The address comes out before `redact`, which could otherwise cut a long one up so it no longer matches.
  const why = (e: unknown) => redact(withoutOwner(e instanceof Error ? e.message : "unknown error", owner));
  try {
    // The one metadata read before the write: its tab titles, ids and protection serve the checks, the error read and the write.
    const meta = await clientFileMeta(api, fileId);
    const before = await fileStateProblems(api, fileId, { meta });
    if (before.length > 0) return refused(before);
    owner = await fileOwnerEmail(api, fileId);
    baseline = await errorCells(api, fileId, meta.titles);
    const lost = [...baseline].filter((key) => key.endsWith("=#REF!")).map((key) => `${key} already shows a lost reference`);
    if (lost.length > 0) return refused(lost);
    // Protection after the cell writes, in the same batch, so a file is never left with new values and old locks.
    const protection = protectionRequests(meta.protection, owner);
    protectionTabs = protection.filter((r) => "addProtectedRange" in r).length;
    // The change highlight last, after the protection: the app's old rule on each day tab out, the new one in.
    rulesBefore = meta.conditionalFormats;
    requests = [...buildCellWrites(meta.tabIds, writes, shownRows), ...protection, ...highlightRequests(meta.tabIds, meta.conditionalFormats, changed)];
  } catch (e) {
    if (e instanceof NotFileOwner) return { ok: false, message: "The coaching account does not own this sheet, so the app cannot set its protection and nothing was written." };
    return { ok: false, message: `The sheet could not be read, so nothing was written (${why(e)}).` };
  }

  // Past this point the write may have been applied. The batch is all or nothing, so a failure never leaves the sheet partly written.
  try {
    await api("POST", `${SHEETS}/${fileId}:batchUpdate`, { requests });
    // The change highlight is checked in the read-back's own metadata read, against the rules read before the write.
    const highlightCheck = (after: ClientFileMeta) =>
      highlightProblems(Object.fromEntries(Object.values(DAY_TAB).filter((tab) => after.titles.includes(tab)).map((tab) => [tab, { sheetId: after.tabIds[tab], rules: after.conditionalFormats[tab] ?? [] }])), changed, rulesBefore);
    const problems = await checkClientFile(api, fileId, writes, { errors: baseline, from: "the sheet before this update" }, { owner }, shownRows, highlightCheck);
    if (problems.length > 0) {
      return { ok: false, message: `The sheet was written but did not pass its read-back check (${listed(problems)}). Nothing was recorded.` };
    }
  } catch (e) {
    return { ok: false, message: `The write or its read-back check failed (${why(e)}). Google applies the write all or not at all, so the sheet either changed fully or not at all; open it to check. Nothing was recorded.` };
  }

  // Record only if the client still points at the file just written.
  let recorded: boolean;
  try {
    recorded = await db.transaction(async (tx) => {
      const rows = await tx
        .update(clients)
        .set({ sheetPlanVersion: planVersion, sheetWrittenAt: now, updatedAt: now })
        .where(and(eq(clients.id, clientId), eq(clients.sheetFileId, fileId)))
        .returning({ id: clients.id });
      if (rows.length > 0) await tx.insert(auditLog).values({ action: "sheet.update", entity: "client", entityId: clientId, meta: { planVersion, protectionTabs, highlightBase: "none" in base ? null : base.version, highlightRows } });
      return rows.length > 0;
    });
  } catch (e) {
    return { ok: false, message: `The sheet now shows plan v${planVersion}, but the app could not record that (${why(e)}). Press Update again.` };
  }
  if (!recorded) return { ok: false, message: "The client's sheet changed while this ran, so the update was not recorded. Reload the page and check which sheet is linked." };

  const notes = setupCellsLeftOut(setup, now);
  const reset = protectionTabs > 0 ? ` Protection reset on ${protectionTabs} tab${protectionTabs === 1 ? "" : "s"}.` : "";
  const message = `Sheet updated to plan v${planVersion}.${reset}${highlightNote(base, highlightRows, detail.timezone)}${notes.length > 0 ? ` Note: ${notes.join("; ")}.` : ""}`;
  return { ok: true, fileId, planVersion, message };
}

/** What the update did with the change highlight, as a sentence for the message (with its leading space). */
function highlightNote(base: Awaited<ReturnType<typeof highlightBaseline>>, rows: number, timeZone: string): string {
  if ("none" in base) return ` No highlights: ${base.none}.`;
  const day = dayLabel(checkinLocalDate(base.checkin, timeZone));
  if (rows === 0) return ` No food rows changed since the check-in on ${day}; highlights cleared.`;
  return ` ${rows} food row${rows === 1 ? "" : "s"} highlighted as changed since the check-in on ${day}.`;
}
