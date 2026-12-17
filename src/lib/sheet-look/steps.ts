/**
 * The Plan sheet look page (Settings, `/app/settings/sheet-look`): the restyle to the plan sheets' look
 * (src/lib/sheets/restyle.ts) on one file at a time, the master template, the prepared template, the test sheet or a
 * client's linked sheet (brand/brand-guide.md, "For the project: the plan sheets' look", steps 2-4). Check plans it and
 * writes nothing; Try on a copy restyles a private copy and runs the app's sheet reads on it; Restyle writes the file
 * itself. A row is named by its key and the file id is always looked up here, never taken from a form.
 *
 * Messages name tabs, cells and counts, never what a cell holds or a client's name.
 */
import { randomUUID } from "node:crypto";
import { asc, eq, isNotNull } from "drizzle-orm";
import { clients } from "../../db/schema";
import type { Db } from "../../db/types";
import { isUuid } from "../checkins/checkin-view";
import { localDate } from "../checkins/schedule";
import { DASHBOARD_READ_FIELDS, DASHBOARD_READ_RANGE, type DashboardReadResponse, dashboardFromSheet, dashboardLayoutProblems, dashboardTabFromResponse } from "../sheets/dashboard-read";
import { DAY_NOTES_READ_FIELDS, DAY_NOTES_READ_RANGES, type DayNotesReadResponse, dayNotesFromSheet, dayNotesLayoutProblems, dayNotesTabsFromResponse } from "../sheets/day-notes-read";
import { isTimeout, trialCopyFolder } from "../sheets/convert-apply";
import { copyFile, sharingProblems } from "../sheets/draft";
import type { GoogleApi } from "../sheets/google-api-type";
import { GoogleTokenExpired, type GoogleSettings, googleFiles, printableError } from "../sheets/google-api";
import { RestyleBatchError, type RestylePlan, type RestyleReport, type RestyleResult, restyleSheet } from "../sheets/restyle";
import { STANDARD_TEXTS_READ_FIELDS, STANDARD_TEXTS_READ_RANGES, type StandardTextsReadResponse, standardTextsFromSheet, standardTextsLayoutProblems, standardTextsTabsFromResponse } from "../sheets/standard-texts-read";
import { SUPPLEMENTS_READ_FIELDS, SUPPLEMENTS_READ_RANGE, type SupplementsReadResponse, supplementsFromSheet, supplementsLayoutProblems, supplementsTabFromResponse } from "../sheets/supplements-read";
import { TRAINING_READ_FIELDS, TRAINING_READ_RANGE, type TrainingReadResponse, trainingFromSheet, trainingLayoutProblems, trainingTabFromResponse } from "../sheets/training-read";
import { oneSheetWritePerClient } from "../sheets/update-sheet";

const SHEETS = "https://sheets.googleapis.com/v4/spreadsheets";
const DRIVE = "https://www.googleapis.com/drive/v3/files";

/** The app's own files, by row key, with the Google settings field that holds each id. */
const FILE_ROWS = [
  { key: "template", label: "Template", field: "templateId" },
  { key: "prepared", label: "Prepared template", field: "preparedTemplateId" },
  { key: "test", label: "Test sheet", field: "testSheetId" },
] as const;

/** One row of the page: its key (sent back with each press), what it is called, and whether it has a file. */
export type SheetLookRow = { key: string; label: string; client: boolean; set: boolean };

/** The page's rows: the three app files (a missing id shows as not set), then every client with a linked sheet, by name. */
export async function sheetLookRows(db: Db): Promise<SheetLookRow[]> {
  const files = await googleFiles({ db });
  const linked = await db.select({ id: clients.id, name: clients.displayName }).from(clients).where(isNotNull(clients.sheetFileId)).orderBy(asc(clients.displayName));
  return [...FILE_ROWS.map((r) => ({ key: r.key, label: r.label, client: false, set: !!files[r.field] })), ...linked.map((c) => ({ key: `client:${c.id}`, label: c.name, client: true, set: true }))];
}

/** Whether a form's row key has a row's shape: one of the app files, or "client:" and a client id. */
export const isRowKey = (key: string) => FILE_ROWS.some((r) => r.key === key) || (key.startsWith("client:") && isUuid(key.slice("client:".length)));

/** The file a row stands for, looked up from its key; a client row carries the client's id and time zone. */
export type SheetLookTarget = { ok: true; fileId: string; label: string; client: { id: string; timezone: string } | null } | { ok: false; message: string };

export async function sheetLookTarget(db: Db, key: string): Promise<SheetLookTarget> {
  const fileRow = FILE_ROWS.find((r) => r.key === key);
  if (fileRow) {
    const fileId = (await googleFiles({ db }))[fileRow.field];
    return fileId ? { ok: true, fileId, label: fileRow.label, client: null } : { ok: false, message: `The ${fileRow.label.toLowerCase()} is not set up: its id is not in the server's Google settings.` };
  }
  const clientId = key.startsWith("client:") ? key.slice("client:".length) : "";
  if (!isUuid(clientId)) return { ok: false, message: "That sheet is not one this page knows. Reload the page." };
  const [row] = await db.select({ fileId: clients.sheetFileId, timezone: clients.timezone }).from(clients).where(eq(clients.id, clientId)).limit(1);
  if (!row) return { ok: false, message: "That client no longer exists." };
  if (!row.fileId) return { ok: false, message: "This client has no linked sheet." };
  return { ok: true, fileId: row.fileId, label: "the client's sheet", client: { id: clientId, timezone: row.timezone } };
}

/** What a plan found, for the page: the report, what stops it, the logo bar, and how many requests it would send. */
export type SheetLookPlan = { report: RestyleReport; unmapped: string[]; logo: RestylePlan["logo"]; requests: number };
const planShown = (plan: RestylePlan): SheetLookPlan => ({ report: plan.report, unmapped: plan.unmapped, logo: plan.logo, requests: plan.requests.length });

/**
 * One of the app's sheet reads on a trial copy, run before the restyle and after. `passes`: no problems either side;
 * `no new problems`: the same problems as before; `fails`: the restyle added problems (`added`) or the read could not
 * run after it (`error`); `not compared`: the read never ran before the restyle (its layout already differs from the
 * template, or the file could not be read), so the restyle's effect on it is unknown (`note` says why).
 */
export type SheetLookRead = { part: string; status: "passes" | "no new problems" | "fails" | "not compared"; before: string[]; after: string[]; added: string[]; error?: string; note?: string };

/** The trial copy left for the coach to open and trash; `private` false means it may be shared and should go now. */
export type SheetLookCopy = { name: string; url: string; private: boolean };

/** One press's outcome. `ok`: a Check with nothing unmapped, a copy whose restyle and reads passed, a Restyle that took. */
export type SheetLookOutcome = {
  ok: boolean;
  message: string;
  plan?: SheetLookPlan;
  applied?: boolean;
  defaultFont?: RestyleResult["defaultFont"];
  defaultFontError?: string;
  afterApply?: RestyleResult["afterApply"];
  /** Client rows' trial copies only. */
  reads?: SheetLookRead[];
  copy?: SheetLookCopy;
};

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
/** A plan stopped by what the mapping does not cover; `outcome` says what that left ("nothing would change"). */
const unmappedText = (n: number, outcome: string) => `Stopped: ${plural(n, "thing")} outside the mapping, so ${outcome}.`;
const cellsChanged = (plan: RestylePlan) => plan.report.tabs.reduce((n, t) => n + t.cellsChanged, 0);

/** A failure's text: a timeout says Google may still be working on it; an expired sign-in is thrown as itself. */
function failure(e: unknown, timeout: string): string {
  if (e instanceof GoogleTokenExpired) throw e;
  return isTimeout(e) ? timeout : printableError(e);
}

/** How to put changed protection right: on a client's sheet, on an app file (template or test sheet), on a trial copy. */
const PROTECTION_REMEDY = {
  client: "press Update sheet for this client to reset it",
  app: "restore them from Version history (File > Version history)",
  copy: "look at them before restyling the sheet itself",
} as const;

/** A failed restyle's protection rules that had already changed when it stopped, with `remedy`; "" when none had. */
function protectionNote(e: unknown, remedy: string): string {
  const rules = e instanceof RestyleBatchError ? (e.protectionChanged ?? []) : [];
  return rules.length > 0 ? ` Before it stopped, ${plural(rules.length, "protection rule")} changed which cells clients can edit or who can edit (${rules.join(", ")}); ${remedy}.` : "";
}

/**
 * What an applied restyle left: whether a fresh check finds nothing more and the borders and protection rules kept
 * their shape. `protectionRemedy` says how to put changed protection right on this file.
 */
function appliedText(result: RestyleResult, protectionRemedy: string): { ok: boolean; text: string } {
  const after = result.afterApply;
  if (!after) return { ok: false, text: "The restyle was not applied." };
  const left = after.requests > 0 || after.unmapped.length > 0;
  const borders = after.borderChanges.count > 0;
  const protection = after.protectionChanges.count > 0;
  const parts = [left ? `a fresh check still finds ${plural(after.requests, "request")}${after.unmapped.length ? ` and ${after.unmapped.length} unmapped` : ""}; press Check again` : "a fresh check finds nothing left to do"];
  if (borders) parts.push(`${plural(after.borderChanges.count, "cell")} changed border shape; look at them`);
  if (protection) parts.push(`${plural(after.protectionChanges.count, "protection rule")} changed which cells clients can edit or who can edit; ${protectionRemedy}`);
  return { ok: !left && !borders && !protection, text: parts.join("; ") };
}

/** Check: reads the file and plans its restyle. Writes nothing. */
export async function lookCheck(connect: () => Promise<GoogleApi>, target: Extract<SheetLookTarget, { ok: true }>, logoLive: boolean): Promise<SheetLookOutcome> {
  const api = await connect();
  let result: RestyleResult;
  try {
    result = await restyleSheet(api, target.fileId, { apply: false, logoLive });
  } catch (e) {
    return { ok: false, message: `The sheet could not be read: ${failure(e, "Google did not answer in time. Nothing was written; press Check again.")}` };
  }
  const plan = planShown(result.plan);
  if (plan.unmapped.length > 0) return { ok: false, message: unmappedText(plan.unmapped.length, "nothing would change"), plan };
  if (plan.requests === 0) {
    // Nothing to send but, maybe, the default font: Google may refuse that one for good, so it alone is no reason to restyle.
    const font = plan.report.defaultFont.to === "unchanged" ? "" : ` (the default font is still ${plan.report.defaultFont.from}; Google may not allow changing it)`;
    return { ok: true, plan, message: `Already in the new look${font}: nothing to restyle. Nothing was written.` };
  }
  const cells = cellsChanged(result.plan);
  // No cell to change but requests to send: name the Logbook's layout or the logo's picture, which aren't cells.
  const extras = cells > 0 ? [] : [...(plan.report.logbookLayout === "changed" ? ["the Logbook's phone layout"] : []), ...(plan.report.logoUpdated ? ["the logo's picture"] : [])];
  const plus = extras.length > 0 ? `, plus ${extras.join(" and ")},` : "";
  return { ok: true, plan, message: `Restyle would change ${plural(cells, "cell")}${plus} in ${plural(plan.requests, "request")}. Nothing was written.` };
}

/**
 * Restyle: the file itself, after `restyleSheet` checks it again (it stops on anything unmapped). A client's sheet is
 * held against Update sheet and Convert while it runs.
 */
export async function lookRestyle(connect: () => Promise<GoogleApi>, target: Extract<SheetLookTarget, { ok: true }>, logoLive: boolean): Promise<SheetLookOutcome> {
  const remedy = target.client ? PROTECTION_REMEDY.client : PROTECTION_REMEDY.app;
  const run = async (): Promise<SheetLookOutcome> => {
    const api = await connect();
    let result: RestyleResult;
    try {
      result = await restyleSheet(api, target.fileId, { apply: true, logoLive });
    } catch (e) {
      return {
        ok: false,
        message: `The restyle did not finish: ${failure(e, "Google did not answer in time, so it may still be applying the restyle")}. Press Check again: a second run picks up where it stopped.${protectionNote(e, remedy)}`,
      };
    }
    const shown = { plan: planShown(result.plan), applied: result.applied, defaultFont: result.defaultFont, ...(result.defaultFontError ? { defaultFontError: result.defaultFontError } : {}), afterApply: result.afterApply };
    if (result.plan.unmapped.length > 0) return { ok: false, message: unmappedText(result.plan.unmapped.length, result.applied ? "only the default font was changed" : "nothing was changed"), ...shown };
    const after = appliedText(result, remedy);
    return { ok: after.ok, message: `Restyled: ${after.text}.`, ...shown };
  };
  if (!target.client) return run();
  return oneSheetWritePerClient(target.client.id, { ok: false, message: "A sheet write for this client is already running." }, run);
}

const rangesQuery = (ranges: readonly string[], fields: string) => `${ranges.map((range) => `ranges=${encodeURIComponent(range)}`).join("&")}&fields=${encodeURIComponent(fields)}`;

/** A read's answer: where the layout differs from the template, else (layout matching) what the read cannot take. */
type ReadProblems = { layout: string[]; problems: string[] };
const readOf = (layout: string[], read: () => { problems: string[] }): ReadProblems => (layout.length ? { layout, problems: [] } : { layout, problems: read().problems });

/** The app's reads of a client's sheet (the Bring in sheet parts' reads), each as its problems. */
const READS: { part: string; query: string; problems: (body: unknown, today: string) => ReadProblems }[] = [
  {
    part: "Dashboard details",
    query: rangesQuery([DASHBOARD_READ_RANGE], DASHBOARD_READ_FIELDS),
    problems: (body, today) => {
      const tab = dashboardTabFromResponse(body as DashboardReadResponse);
      return readOf(dashboardLayoutProblems(tab), () => dashboardFromSheet(tab, today));
    },
  },
  {
    part: "day notes",
    query: rangesQuery(DAY_NOTES_READ_RANGES, DAY_NOTES_READ_FIELDS),
    problems: (body) => {
      const tabs = dayNotesTabsFromResponse(body as DayNotesReadResponse);
      return readOf(dayNotesLayoutProblems(tabs), () => dayNotesFromSheet(tabs));
    },
  },
  {
    part: "training",
    query: rangesQuery([TRAINING_READ_RANGE], TRAINING_READ_FIELDS),
    problems: (body) => {
      const tab = trainingTabFromResponse(body as TrainingReadResponse);
      return readOf(trainingLayoutProblems(tab), () => trainingFromSheet(tab));
    },
  },
  {
    part: "supplements",
    query: rangesQuery([SUPPLEMENTS_READ_RANGE], SUPPLEMENTS_READ_FIELDS),
    problems: (body) => {
      const tab = supplementsTabFromResponse(body as SupplementsReadResponse);
      return readOf(supplementsLayoutProblems(tab), () => supplementsFromSheet(tab));
    },
  },
  {
    part: "standard texts",
    query: rangesQuery(STANDARD_TEXTS_READ_RANGES, STANDARD_TEXTS_READ_FIELDS),
    problems: (body) => {
      const tabs = standardTextsTabsFromResponse(body as StandardTextsReadResponse);
      return readOf(standardTextsLayoutProblems(tabs), () => standardTextsFromSheet(tabs));
    },
  },
];

type ReadRun = { part: string } & (ReadProblems | { error: string });

/** Each read's problems on a file, or why it could not be read. */
async function runReads(api: GoogleApi, fileId: string, today: string): Promise<ReadRun[]> {
  const out: ReadRun[] = [];
  for (const read of READS) {
    try {
      out.push({ part: read.part, ...read.problems(await api("GET", `${SHEETS}/${fileId}?${read.query}`), today) });
    } catch (e) {
      if (e instanceof GoogleTokenExpired) throw e;
      out.push({ part: read.part, error: printableError(e) });
    }
  }
  return out;
}

/** One read before the restyle and after, compared (see `SheetLookRead`). */
export function compareRead(part: string, before: ReadRun | undefined, after: ReadRun): SheetLookRead {
  const was = before && !("error" in before) ? [...before.layout, ...before.problems] : [];
  const now = "error" in after ? [] : [...after.layout, ...after.problems];
  if (!before || "error" in before) return { part, status: "not compared", before: was, after: now, added: [], note: `the read could not run before the restyle${before ? ` (${before.error})` : ""}` };
  if (before.layout.length > 0) return { part, status: "not compared", before: was, after: now, added: [], note: "the sheet already fails this read's layout check, so the read never ran" };
  if ("error" in after) return { part, status: "fails", before: was, after: now, added: [], error: after.error };
  const added = now.filter((p) => !was.includes(p));
  return { part, status: added.length > 0 ? "fails" : was.length > 0 ? "no new problems" : "passes", before: was, after: now, added };
}

/**
 * Try on a copy: copies the file into the private coaching folder (where the prepared template sits, as the Bring in
 * sheet trial copies), deletes it if it is shared with anyone beyond its owner and the service account, restyles the
 * copy, and for a client's sheet runs the app's reads on the copy before and after. The original is only copied, never
 * written. The copy is kept, passed or not, for the coach to open and trash; its link is given whenever it exists.
 * `connectCopy` signs in without a time limit for the files.copy alone (aborting one on our side would not stop it at
 * Google, and could leave a copy with no id to delete it by); `connect` signs in with the page's limit for every other
 * call (the folder lookup, the sharing check, a delete, the reads and the restyle).
 */
export async function lookTrialCopy(
  connectCopy: () => Promise<GoogleSettings>,
  connect: () => Promise<GoogleApi>,
  target: Extract<SheetLookTarget, { ok: true }>,
  logoLive: boolean,
  now: Date,
): Promise<SheetLookOutcome> {
  // Worked out before anything is made, so nothing after the copy can fail before its link is given.
  const today = target.client ? localDate(now, target.client.timezone) : "";
  // Unique per attempt; a client's copy is named without the client's name, as the conversion's trial copies are.
  const what = target.client ? "client sheet" : target.label;
  const name = `LOOK TRIAL COPY (delete me) ${what} ${now.toISOString().slice(0, 10)} ${randomUUID().slice(0, 4)}`;
  const settings = await connectCopy();
  const api = await connect();
  let copyId: string;
  try {
    const folderId = await trialCopyFolder(api, settings.preparedId);
    copyId = await copyFile(settings.api, target.fileId, folderId, name);
  } catch (e) {
    if (e instanceof GoogleTokenExpired) throw e;
    return { ok: false, message: `The sheet could not be copied, so nothing was made or written (${printableError(e)}).` };
  }
  const link = (isPrivate: boolean): SheetLookCopy => ({ name, url: `https://docs.google.com/spreadsheets/d/${copyId}/edit`, private: isPrivate });

  try {
    const shared = await sharingProblems(api, copyId, settings.allowedEmails);
    if (shared.length > 0) {
      const why = `The copy is shared with ${plural(shared.length, "account")} beyond its owner (the folder it sits in is shared), so it was not restyled.`;
      try {
        await api("DELETE", `${DRIVE}/${copyId}?supportsAllDrives=true`);
      } catch {
        return { ok: false, message: `${why} It could not be deleted: delete it now.`, copy: link(false) };
      }
      return { ok: false, message: `${why} The copy was deleted.` };
    }
  } catch (e) {
    const text = e instanceof GoogleTokenExpired ? e.message : printableError(e);
    return { ok: false, message: `The copy's sharing could not be read, so it was not restyled (${text}). It may be shared: delete it now.`, copy: link(false) };
  }
  const copy = link(true);

  let before: ReadRun[] = [];
  let result: RestyleResult;
  try {
    if (target.client) before = await runReads(api, copyId, today);
    result = await restyleSheet(api, copyId, { apply: true, logoLive });
  } catch (e) {
    const text = e instanceof GoogleTokenExpired ? e.message : failure(e, "Google did not answer in time, so it may still be applying the restyle to the copy");
    return { ok: false, message: `The restyle of the copy did not finish: ${text}. Open the copy to see where it stopped, then trash it.${protectionNote(e, PROTECTION_REMEDY.copy)}`, copy };
  }
  const shown = { plan: planShown(result.plan), applied: result.applied, defaultFont: result.defaultFont, ...(result.defaultFontError ? { defaultFontError: result.defaultFontError } : {}), afterApply: result.afterApply, copy };
  if (result.plan.unmapped.length > 0) return { ok: false, message: `${unmappedText(result.plan.unmapped.length, "nothing more was changed on the copy")} Trash the copy.`, ...shown };

  let reads: SheetLookRead[] | undefined;
  if (target.client) {
    try {
      const after = await runReads(api, copyId, today);
      reads = after.map((a) => compareRead(a.part, before.find((b) => b.part === a.part), a));
    } catch (e) {
      const text = e instanceof GoogleTokenExpired ? e.message : printableError(e);
      return { ok: false, message: `The copy was restyled but the sheet reads could not run (${text}). Open the copy, then trash it.`, ...shown };
    }
  }
  // Only the copy changed, so there is nothing to reset; the real sheet's restyle would do the same.
  const after = appliedText(result, PROTECTION_REMEDY.copy);
  const failedReads = (reads ?? []).filter((r) => r.status === "fails");
  const notCompared = (reads ?? []).filter((r) => r.status === "not compared");
  const compared = (reads ?? []).length - failedReads.length - notCompared.length;
  // A read not compared is left out of `ok` (the restyle did not break it, as far as is known) but never said to pass.
  const readsText = !reads
    ? "sheet reads are for client sheets, so none ran"
    : [
        failedReads.length ? `${plural(failedReads.length, "sheet read")} failed on the copy` : null,
        compared ? `${compared === reads.length ? "every sheet read" : plural(compared, "sheet read")} found no new problems on the copy` : null,
        notCompared.length ? `${plural(notCompared.length, "sheet read")} not compared (each one says why: it could not be read before the restyle, or the sheet already fails its layout check)` : null,
      ]
        .filter(Boolean)
        .join(", ");
  return {
    ok: after.ok && failedReads.length === 0,
    message: `The copy was restyled: ${after.text}; ${readsText}. Open it on a computer and on a phone, then trash it.`,
    ...shown,
    ...(reads ? { reads } : {}),
  };
}
