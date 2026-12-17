import { randomUUID } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import type { Db } from "../../db/types";
import { auditLog, clients } from "../../db/schema";
import { getClientDetail, getSeasoningBlocks, listFoods } from "../dashboard/queries";
import { seasoningSetOf } from "../foodbank/seasoning";
import { buildFoodBank } from "../nutrition/calc";
import type { Plan } from "../plan/types";
import { type ClientFileWrites, planToClientFile } from "./client-file";
import type { FormulaClient } from "./client-formulas";
import { createClientDraft, verifyDraft } from "./draft";
import type { GoogleApi } from "./google-api-type";
import { redact } from "./google-api";
import { type ClientSetup, clientSetupCells } from "./setup-cells";
import { assertManagedFormulasComplete } from "./sheet-write";
import { trainingRowsToShow } from "./training-cells";

export type DraftResult = { ok: true; fileId: string } | { ok: false; message: string };

const DRIVE = "https://www.googleapis.com/drive/v3/files";

/** The private folder is wherever the prepared template sits, so drafts land beside it and nowhere else. */
export async function folderOf(api: GoogleApi, fileId: string): Promise<string> {
  const { parents } = (await api("GET", `${DRIVE}/${fileId}?supportsAllDrives=true&fields=parents`)) as { parents?: string[] };
  if (!parents?.[0]) throw new Error("the prepared template has no parent folder");
  return parents[0];
}

/**
 * The cells the app writes to a client file for this plan and client setup, at `now` (the time-zone shift is worked
 * out for that instant). Making a draft and updating a sheet both use this, so they always write the same cells.
 */
export async function clientFileWritesFor(db: Db, plan: Plan, client: FormulaClient, now: Date): Promise<ClientFileWrites> {
  const bank = buildFoodBank(await listFoods(db));
  const seasoning = seasoningSetOf(await getSeasoningBlocks(db));
  return planToClientFile(plan, bank, seasoning, client, now);
}

/**
 * Setup the client record does not have at `now`, so the sheet shows its own blank or "not set" for it; said so the
 * coach knows what to set in the app (empty when nothing is missing).
 */
export function setupCellsLeftOut(setup: ClientSetup, now: Date): string[] {
  const cells = clientSetupCells(setup, now);
  const notes: string[] = [];
  if (!("O10" in cells)) notes.push("the check-in day is blank on the sheet: no check-in schedule is set");
  if (!("O11" in cells)) notes.push("the start date is blank on the sheet: no start date is set");
  return notes;
}

const remove = (api: GoogleApi, id: string) => api("DELETE", `${DRIVE}/${id}?supportsAllDrives=true`);

/**
 * Makes the client's private draft sheet from their latest saved plan, checks it by reading it back, and records its
 * Drive id on the client. It never shares the file (the coach does that by hand). A client gets one draft: if one
 * exists this refuses, so a click twice or from two tabs cannot leave stray copies; a draft that fails its read-back
 * check is deleted and not recorded. Writes that do not hold every managed formula throw before any copy is made.
 */
export async function makeDraftForClient(
  db: Db,
  api: GoogleApi,
  google: { preparedId: string; allowedEmails: readonly string[] },
  clientId: string,
  now: Date,
): Promise<DraftResult> {
  const detail = await getClientDetail(db, clientId, now);
  if (!detail) return { ok: false, message: "That client no longer exists." };
  const [row] = await db.select({ sheetFileId: clients.sheetFileId, startDate: clients.startDate, showDate: clients.showDate, displayName: clients.displayName, email: clients.email, phone: clients.phone }).from(clients).where(eq(clients.id, clientId)).limit(1);
  if (row?.sheetFileId) return { ok: false, message: "This client already has a draft sheet." };
  if (!detail.plan || detail.planVersion === null) return { ok: false, message: "Save a plan first; the draft is made from it." };

  const writes = await clientFileWritesFor(db, detail.plan, { ...detail.schedule, startDate: row?.startDate ?? null, showDate: row?.showDate ?? null, contact: { name: row?.displayName ?? "", email: row?.email ?? null, phone: row?.phone ?? null } }, now);
  // The read-back compares only the cells that are written, so a managed formula cell left out of the writes would keep
  // the prepared template's formula unseen. Refused (thrown, like any bad write) before any file is read or copied.
  assertManagedFormulasComplete(writes);

  const folderId = await folderOf(api, google.preparedId);
  // Unique per attempt, so a "delete by hand" message can name exactly one file.
  const name = `${detail.name} - draft ${now.toISOString().slice(0, 10)} ${randomUUID().slice(0, 4)}`;
  // The template hides the weekend blocks of the Training Plan and the Logbook; a programme that uses one shows it.
  const shownRows = trainingRowsToShow(detail.plan);
  const fileId = await createClientDraft(api, { preparedId: google.preparedId, folderId, name }, writes, shownRows);

  const discard = async (why: string): Promise<DraftResult> => {
    try {
      await remove(api, fileId);
    } catch {
      return { ok: false, message: `${why} The draft could not be deleted; delete the file named "${name}" in the private Drive folder by hand.` };
    }
    return { ok: false, message: `${why} The draft was deleted.` };
  };

  // Past this point the copy exists, so any failure must delete it.
  try {
    const problems = await verifyDraft(api, fileId, writes, google.preparedId, google.allowedEmails, shownRows);
    if (problems.length > 0) {
      const shown = problems.slice(0, 3).join("; ");
      return await discard(`The draft did not pass its read-back check (${problems.length} problem${problems.length === 1 ? "" : "s"}: ${shown}).`);
    }

    // Claim the client only if nobody else did meanwhile; the loser's copy is deleted.
    const claimed = await db.transaction(async (tx) => {
      const rows = await tx
        .update(clients)
        .set({ sheetFileId: fileId, sheetPlanVersion: detail.planVersion, sheetWrittenAt: now, updatedAt: now })
        .where(and(eq(clients.id, clientId), isNull(clients.sheetFileId)))
        .returning({ id: clients.id });
      if (rows.length > 0) await tx.insert(auditLog).values({ action: "sheet.draft.make", entity: "client", entityId: clientId, meta: { planVersion: detail.planVersion } });
      return rows.length > 0;
    });
    if (!claimed) return await discard(`Another draft was made for this client at the same time. This one is not used; the one linked from the client page is the draft.`);
  } catch (e) {
    return discard(`The draft could not be checked or recorded (${redact(e instanceof Error ? e.message : "unknown error")}).`);
  }
  return { ok: true, fileId };
}
