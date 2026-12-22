import { CLIENT_TABS, COACHING_TAB, type ClientFileWrites, FOOD_MENU_TAB } from "./client-file";
import type { GoogleApi } from "./google-api-type";
import { fileOwnerEmail, hideOwnerIn, protectionProblems, protectionRequests } from "./protection";
import { ALLOW_EXTERNAL_IMAGES_REQUEST } from "./restyle-logo";
import { clientFileMeta, fileStateProblems, problemList, referenceCheck, typedCells, writtenCellProblems } from "./sheet-check";
import { assertClientFileWrites, buildCellWrites, buildTemplatePrep, preparedTemplateWrites, templateFormulaProblems } from "./sheet-write";
import type { RowSpan } from "./training-cells";

const DRIVE = "https://www.googleapis.com/drive/v3/files";
const SHEETS = "https://sheets.googleapis.com/v4/spreadsheets";

/**
 * Deletes a copy that `cause` spoiled, then throws `cause`. If the delete fails too, the error says which file is left
 * behind (`what`, and that it may hold coach-only content) so it is not lost.
 */
async function dropCopy(api: GoogleApi, id: string, cause: unknown, what: string): Promise<never> {
  try {
    await api("DELETE", `${DRIVE}/${id}?supportsAllDrives=true`);
  } catch (cleanup) {
    throw new AggregateError([cause, cleanup], `${what} could not be deleted; delete it by hand, it may hold coach-only content`);
  }
  throw cause;
}

/**
 * Copies a Drive file into `folderId` (owned by whoever the token acts as) and returns the new id, checked to be a
 * different file. A Drive copy drops the sheet's "Allow access" for pictures from outside Google (tested),
 * which the plan sheets' logo needs, so a source that has it passes it on: without it a new client's sheet would show
 * the logo as #REF and ask the client to allow it. If that write fails the copy is deleted, so a throw means no copy.
 */
export async function copyFile(api: GoogleApi, sourceId: string, folderId: string, name: string): Promise<string> {
  const source = (await api("GET", `${SHEETS}/${sourceId}?fields=properties(importFunctionsExternalUrlAccessAllowed)`)) as { properties?: { importFunctionsExternalUrlAccessAllowed?: unknown } } | undefined;
  const copy = (await api("POST", `${DRIVE}/${sourceId}/copy?supportsAllDrives=true`, { name, parents: [folderId] })) as { id?: unknown };
  if (typeof copy.id !== "string" || copy.id.length === 0 || copy.id === sourceId) throw new Error("Drive's copy response had no usable file id");
  if (source?.properties?.importFunctionsExternalUrlAccessAllowed === true) {
    // The copy exists now, but every caller takes a throw from here as "no copy was made", so a failed write deletes it.
    try {
      await api("POST", `${SHEETS}/${copy.id}:batchUpdate`, { requests: [ALLOW_EXTERNAL_IMAGES_REQUEST] });
    } catch (e) {
      return dropCopy(api, copy.id, e, `copying "${name}" failed and the copy ${copy.id}`);
    }
  }
  return copy.id;
}

/** Runs `steps` against a new copy and returns its id; if one fails, deletes the half-made copy and rethrows (see `dropCopy`). */
async function buildCopy(api: GoogleApi, sourceId: string, folderId: string, name: string, steps: (id: string) => Promise<void>): Promise<string> {
  const id = await copyFile(api, sourceId, folderId, name);
  try {
    await steps(id);
    return id;
  } catch (e) {
    return dropCopy(api, id, e, `building "${name}" failed and the half-made copy ${id}`);
  }
}

/** How many problems a thrown message names; the rest are counted. */
const PROBLEMS_SHOWN = 5;
/** A template mismatch names more: the first real run may find a few dozen readers the table lacks, and each run costs a round trip. */
const TEMPLATE_PROBLEMS_SHOWN = 40;

/**
 * Makes the prepared template, once: a copy of the master template sheet turned into a file shaped like a client
 * file, with the nine client tabs and no Coaching or Food Menu tab. Client files are copies of this, not of the
 * master: a Drive copy starts with no version history, so a client with edit access cannot open Version history and
 * find the Food Menu, billing or logs. Keep the prepared template private and never share it. Returns its id.
 *
 * On the fresh copy, in this order, and any failure deletes the copy (see `buildCopy`):
 * 1. Read, before any write: the tabs (Coaching, the Food Menu and the nine client tabs must all be there), and every
 *    client tab's cells as typed. Refuse unless the template's formulas that read Coaching are exactly the app's
 *    table (`templateFormulaProblems`): the app can only replace the readers it knows.
 *    Read the copy's owner too (`fileOwnerEmail`), which every client tab's protection names as its only editor.
 * 2. One all-or-nothing `spreadsheets.batchUpdate` (`buildTemplatePrep`): time zone and locale, the day tabs' Food
 *    Menu dropdowns removed, the managed formulas written for an empty plan and no client, Coaching and the Food
 *    Menu deleted; then each client tab's protection set as a client file has it (`protectionRequests`), so drafts
 *    copied from it start right.
 * 3. Read back: everything `fileStateProblems` checks (nine tabs, time zone, locale, a formula in every managed cell);
 *    the client protection exactly (`protectionProblems`); every managed formula holds exactly the text written and is not stored as text; and no
 *    rule or named range points at a missing tab (`referenceCheck`). Error values are not checked here, unlike in a
 *    client file: the day tabs' Food Menu lookups show `#REF!` in the prepared template until a draft writes values
 *    over them, and `verifyDraft` then refuses any that is left. Sharing is not checked either.
 * `now` is the instant the formulas are worked out for (see `preparedTemplateWrites`).
 */
export async function prepareClientTemplate(api: GoogleApi, opts: { sourceId: string; folderId: string; name: string }, now: Date): Promise<string> {
  return buildCopy(api, opts.sourceId, opts.folderId, opts.name, async (id) => {
    const { tabIds, protection } = await clientFileMeta(api, id);
    for (const tab of [COACHING_TAB, FOOD_MENU_TAB, ...CLIENT_TABS]) if (tabIds[tab] === undefined) throw new Error(`the template has no "${tab}" tab`);
    const unmatched = templateFormulaProblems(await typedCells(api, id, CLIENT_TABS));
    if (unmatched.length > 0) throw new Error(`the template's formulas that read Coaching do not match the app's formula table, so nothing was written (${problemList(unmatched, TEMPLATE_PROBLEMS_SHOWN)})`);
    const owner = await fileOwnerEmail(api, id);

    let problems: string[];
    try {
      // The coach tabs' own rules go with the tabs; `protectionRequests` touches client tabs only.
      await api("POST", `${SHEETS}/${id}:batchUpdate`, { requests: [...buildTemplatePrep(tabIds, now), ...protectionRequests(protection, owner)] });

      const after = await clientFileMeta(api, id);
      problems = [
        ...(await fileStateProblems(api, id, { meta: after })),
        ...protectionProblems(after.protection, owner),
        ...(await writtenCellProblems(api, id, preparedTemplateWrites(now))),
        ...(await referenceCheck(api, id)),
      ];
    } catch (e) {
      // Google's error about a protection request can echo the editor, the owner's address.
      hideOwnerIn(e, owner);
    }
    if (problems.length > 0) throw new Error(`the prepared template did not pass its read-back check (${problemList(problems, PROBLEMS_SHOWN)})`);
  });
}

/**
 * Makes a private draft client file: a copy of the prepared template in `folderId` with the plan's values and formulas written.
 * It is never shared; the coach shares it by hand once the plan is built. The writes are checked before anything is
 * written, go in as one `spreadsheets.batchUpdate` together with the rows the plan needs shown (see
 * `buildCellWrites`) and each client tab's protection (`protectionRequests`, none for a tab the prepared template
 * already has right; the copy's owner, read with `fileOwnerEmail`, is the only editor), and a failed draft is deleted
 * (see `buildCopy`). Returns the new file's id.
 */
export async function createClientDraft(api: GoogleApi, opts: { preparedId: string; folderId: string; name: string }, writes: ClientFileWrites, shownRows: readonly RowSpan[] = []): Promise<string> {
  return buildCopy(api, opts.preparedId, opts.folderId, opts.name, async (id) => {
    assertClientFileWrites(writes);
    const meta = await clientFileMeta(api, id);
    const owner = await fileOwnerEmail(api, id);
    const requests = [...buildCellWrites(meta.tabIds, writes, shownRows), ...protectionRequests(meta.protection, owner)];
    // Google's error about a protection request can echo the editor, the owner's address.
    await api("POST", `${SHEETS}/${id}:batchUpdate`, { requests }).catch((e) => hideOwnerIn(e, owner));
  });
}
