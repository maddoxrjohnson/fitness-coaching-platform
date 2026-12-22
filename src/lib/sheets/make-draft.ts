import { randomUUID } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import type { Db } from "../../db/types";
import { auditLog, clients } from "../../db/schema";
import { clientFileWritesFor, clientForSheet } from "./client-writes";
import { createClientDraft } from "./draft";
import type { GoogleApi } from "./google-api-type";
import { errorFields } from "../log/error-fields";
import { errorReason } from "./google-api";
import { problemList, verifyDraft } from "./sheet-check";
import { assertManagedFormulasComplete } from "./sheet-write";
import { trainingRowsToShow } from "./training-cells";

type DraftResult = { ok: true; fileId: string } | { ok: false; message: string };

const DRIVE = "https://www.googleapis.com/drive/v3/files";

/** The private folder is wherever the prepared template sits, so drafts land beside it and nowhere else. */
export async function folderOf(api: GoogleApi, fileId: string): Promise<string> {
  const { parents } = (await api("GET", `${DRIVE}/${fileId}?supportsAllDrives=true&fields=parents`)) as { parents?: string[] };
  if (!parents?.[0]) throw new Error("the prepared template has no parent folder");
  return parents[0];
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
  const client = await clientForSheet(db, clientId, now);
  if (!client) return { ok: false, message: "That client no longer exists." };
  const { detail, setup } = client;
  if (client.fileId) return { ok: false, message: "This client already has a draft sheet." };
  if (!detail.plan || detail.planVersion === null) return { ok: false, message: "Save a plan first; the draft is made from it." };

  const writes = await clientFileWritesFor(db, detail.plan, setup, now);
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
    if (problems.length > 0) return await discard(`The draft did not pass its read-back check (${problemList(problems, 3)}).`);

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
    console.error("sheet draft not checked or recorded", errorFields(e));
    return discard(`The draft could not be checked or recorded (${errorReason(e)}).`);
  }
  return { ok: true, fileId };
}
