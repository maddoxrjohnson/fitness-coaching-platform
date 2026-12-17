import { desc, eq } from "drizzle-orm";
import { auditLog, clients, planVersions } from "../../db/schema";
import type { Db } from "../../db/types";
import { isUuid } from "../checkins/checkin-view";
import { withDefaults } from "../plan/types";
import type { GoogleApi } from "./google-api-type";
import { GoogleTokenExpired, redact } from "./google-api";
import { parseTrackerRows, type TrackerDay } from "./tracker";
import { storeTrackerRows, trackerReadUrl, trackerValues } from "./tracker-read";

export type LinkResult = { ok: true; message: string } | { ok: false; message: string };

const DRIVE = "https://www.googleapis.com/drive/v3/files";
const SHEET_MIME = "application/vnd.google-apps.spreadsheet";
const EXCEL_MIMES = ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "application/vnd.ms-excel"];
const FILE_ID = /^[A-Za-z0-9_-]{25,}$/;
// docs.google.com paths: plain, with a signed-in account (/u/1/), or under a Workspace domain (/a/example.com/).
const SHEET_PATH = /^\/(?:a\/[^/]+\/)?spreadsheets\/(?:u\/\d+\/)?d\/([^/]+)(?:\/|$)/;

const GONE: LinkResult = { ok: false, message: "That client no longer exists." };
const TAKEN: LinkResult = { ok: false, message: "That sheet is already linked to another client." };

const reason = (e: unknown) => redact(e instanceof Error ? e.message : "unknown error");

const fmtDate = (d: string) =>
  new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric", year: "numeric" }).format(new Date(`${d}T00:00:00Z`));

/**
 * The Drive id in a sheet's address-bar link (docs.google.com/spreadsheets/d/<id>/..., also with /u/<n>/ or under
 * /a/<domain>/), or a bare id; null for anything else.
 */
export function parseSheetLink(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const text = input.trim();
  if (text.length === 0 || text.length > 2000) return null;
  if (FILE_ID.test(text)) return text;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.hostname !== "docs.google.com") return null;
  const m = SHEET_PATH.exec(url.pathname);
  return m && FILE_ID.test(m[1]) ? m[1] : null;
}

/** True for a unique violation of the sheet-file index (drizzle may wrap the driver error). */
export function isSheetConflict(e: unknown): boolean {
  type Err = { code?: string; constraint_name?: string; constraint?: string; message?: string; cause?: unknown };
  for (let err = e as Err | undefined, i = 0; err && i < 3; err = err.cause as Err | undefined, i++) {
    if (err.code === "23505" && `${err.constraint_name ?? err.constraint ?? err.message ?? ""}`.includes("clients_sheet_file_id_uq")) return true;
  }
  return false;
}

const linkedElsewhere = async (db: Db, fileId: string) => (await db.select({ id: clients.id }).from(clients).where(eq(clients.sheetFileId, fileId)).limit(1)).length > 0;

type DriveFile = { mimeType?: string; trashed?: boolean; owners?: { me?: boolean }[] };

/**
 * Whether a sheet's date could be the client's start: from 2 years before `now` to 1 year after. A date outside that
 * is more likely a typo in the sheet, and the start date cannot be edited in the app yet.
 */
function believableStart(date: string, now: Date): boolean {
  const t = Date.parse(`${date}T00:00:00Z`);
  const yearsAway = (n: number) => Date.UTC(now.getUTCFullYear() + n, now.getUTCMonth(), now.getUTCDate());
  return t >= yearsAway(-2) && t <= yearsAway(1);
}

/** Why the file cannot be linked, or null: it must be a Google Sheet, not in the trash, owned by the signed-in coaching account. */
function fileProblem(file: DriveFile): string | null {
  if (file.mimeType !== SHEET_MIME) {
    return EXCEL_MIMES.includes(file.mimeType ?? "")
      ? "That file is an uploaded Excel file, not a Google Sheet. Open it in Google Sheets, choose File, Save as Google Sheets, and link the new sheet."
      : "That file is not a Google Sheet. If it is an uploaded spreadsheet, open it in Google Sheets, save it as a Google Sheet, and link that.";
  }
  if (file.trashed) return "That sheet is in the coaching Drive's trash. Restore it first.";
  if (!file.owners?.some((o) => o.me === true)) return "That sheet is not owned by the coaching account. Only sheets in the coaching account's own Drive can be linked.";
  return null;
}

/** The parts of a plan the app can manage on the sheet, with what each is called and its section in the plan editor. */
const MANAGED_PARTS = [
  { part: "training", what: "training programme", section: "Training" },
  { part: "supplements", what: "supplement list", section: "Supplements" },
  { part: "dayNotes", what: "day-tab notes and water", section: "Day notes and water" },
  { part: "dashboard", what: "Dashboard details", section: "Dashboard details" },
  { part: "standardTexts", what: "standard texts", section: "Standard texts" },
] as const;
type ManagedPart = (typeof MANAGED_PARTS)[number];

/** The refusal for a plan that has `parts` managed by the app, naming each and the editor section to switch it off in. */
function managedRefusal(parts: readonly ManagedPart[]): LinkResult {
  const and = (words: string[]) => (words.length === 1 ? words[0] : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`);
  const what = and(parts.map((p) => p.what));
  const one = parts.length === 1;
  return {
    ok: false,
    message: `This client's plan has its ${what} managed by the app, so the next Update sheet would replace ${one ? `the ${parts[0].what}` : "them"} on this sheet. Turn ${one ? "that switch" : "those switches"} off in the plan editor's ${and(parts.map((p) => p.section))} section${one ? "" : "s"} and save, then link the sheet.`,
  };
}

/**
 * The parts of the client's latest plan the app manages (training programme, supplement list, day-tab notes and
 * water, Dashboard details, standard texts): Update sheet would
 * then write the plan's over the sheet's. Empty when none is, or there is no plan.
 */
async function managedParts(db: Pick<Db, "select">, clientId: string): Promise<ManagedPart[]> {
  const [latest] = await db.select({ data: planVersions.data }).from(planVersions).where(eq(planVersions.clientId, clientId)).orderBy(desc(planVersions.version)).limit(1);
  if (!latest) return [];
  const plan = withDefaults(latest.data);
  return MANAGED_PARTS.filter(({ part }) => plan[part].managed);
}

/**
 * Links a sheet made by hand before the app to the client, and saves its Daily Tracker. Only reads Google (a Drive
 * metadata GET and the tracker GET): it never writes to the file and never reads or changes its sharing. `connect`
 * signs in and is called only once the database says the link could go ahead. The app has not written its plan to
 * the file, so the written version and time stay null. An empty start date is taken from the sheet's earliest date
 * when that date is believable (see `believableStart`); a set one is never changed. `reserved` are the app's own
 * files (templates), which are never linked.
 */
export async function linkExistingSheet(
  db: Db,
  connect: () => Promise<GoogleApi>,
  clientId: string,
  input: unknown,
  now: Date,
  reserved: readonly string[] = [],
): Promise<LinkResult> {
  if (!isUuid(clientId)) return GONE;
  const [row] = await db.select({ sheetFileId: clients.sheetFileId }).from(clients).where(eq(clients.id, clientId)).limit(1);
  if (!row) return GONE;
  if (row.sheetFileId) return { ok: false, message: "This client already has a sheet." };
  const managed = await managedParts(db, clientId);
  if (managed.length > 0) return managedRefusal(managed);
  const fileId = parseSheetLink(input);
  if (!fileId) return { ok: false, message: "Paste the sheet's link from the address bar, or its file id." };
  if (reserved.includes(fileId)) return { ok: false, message: "That is the app's own template, not a client sheet." };
  if (await linkedElsewhere(db, fileId)) return TAKEN;

  // Outside the tries below, so an expired sign-in reaches the caller as itself.
  const api = await connect();

  let file: DriveFile;
  try {
    file = (await api("GET", `${DRIVE}/${fileId}?supportsAllDrives=true&fields=${encodeURIComponent("mimeType,trashed,owners(me)")}`)) as DriveFile;
  } catch (e) {
    if (e instanceof GoogleTokenExpired) throw e;
    return { ok: false, message: `The coaching account cannot open that file (${reason(e)}). Check the link, and that the file is in the coaching Drive.` };
  }
  const problem = fileProblem(file);
  if (problem) return { ok: false, message: problem };

  let body: unknown;
  try {
    body = await api("GET", trackerReadUrl(fileId));
  } catch (e) {
    if (e instanceof GoogleTokenExpired) throw e;
    return { ok: false, message: `The sheet's Daily Tracker could not be read, so it was not linked (${reason(e)}).` };
  }
  let days: TrackerDay[];
  let ignored: number;
  try {
    ({ days, ignored } = parseTrackerRows(trackerValues(body)));
  } catch (e) {
    // The layout message names only labels, never a client's entry.
    return { ok: false, message: `${e instanceof Error ? e.message : "The Daily Tracker could not be read."} The sheet was not linked.` };
  }
  if (days.length === 0) return { ok: false, message: "The tracker has no dates: the start date is not set in the sheet. Set it there, then link the sheet." };
  // The rows come in sheet order, so the earliest date is looked for rather than assumed to be first.
  const sheetStart = days.reduce((min, d) => (d.date < min ? d.date : min), days[0].date);
  const believable = believableStart(sheetStart, now);

  let outcome: "gone" | "has" | "taken" | { managed: ManagedPart[] } | { hadStart: string | null; stored: boolean };
  try {
    outcome = await db.transaction(async (tx) => {
      const [locked] = await tx.select({ sheetFileId: clients.sheetFileId, startDate: clients.startDate }).from(clients).where(eq(clients.id, clientId)).for("update");
      if (!locked) return "gone";
      if (locked.sheetFileId) return "has";
      // A plan saved while Google was read (best effort: a save does not take the client's row lock).
      const managedNow = await managedParts(tx, clientId);
      if (managedNow.length > 0) return { managed: managedNow };
      if (await linkedElsewhere(tx, fileId)) return "taken";
      const startDateSet = locked.startDate === null && believable;
      await tx
        .update(clients)
        .set({ sheetFileId: fileId, sheetPlanVersion: null, sheetWrittenAt: null, updatedAt: now, ...(startDateSet ? { startDate: sheetStart } : {}) })
        .where(eq(clients.id, clientId));
      await tx.insert(auditLog).values({ action: "sheet.link", entity: "client", entityId: clientId, meta: { days: days.length, startDateSet } });
      // In a savepoint, so rows that fail to save leave the link in place (Refresh tracker reads them again).
      let stored = false;
      try {
        stored = (await tx.transaction((sp) => storeTrackerRows(sp, clientId, fileId, days, ignored, now))) === "saved";
      } catch {
        // A failed insert's error quotes the row's values, so its text is left out.
      }
      return { hadStart: locked.startDate, stored };
    });
  } catch (e) {
    // Two links of the same file at once: the unique index stops the second.
    if (isSheetConflict(e)) return TAKEN;
    return { ok: false, message: "The sheet could not be linked. Try again." };
  }
  if (outcome === "gone") return GONE;
  if (outcome === "has") return { ok: false, message: "This client already has a sheet." };
  if (outcome === "taken") return TAKEN;
  if ("managed" in outcome) return managedRefusal(outcome.managed);

  const n = days.length;
  const parts = [`Sheet linked. The tracker has ${n} dated day${n === 1 ? "" : "s"}.`];
  if (!believable)
    parts.push(
      `The sheet's earliest date, ${fmtDate(sheetStart)}, looks wrong (more than 2 years ago or 1 year ahead), so the start date was ${outcome.hadStart === null ? "left empty" : "not compared with it"}. Check the dates in the sheet.`,
    );
  else if (outcome.hadStart === null) parts.push(`Start date set to ${fmtDate(sheetStart)} from the sheet.`);
  else if (outcome.hadStart !== sheetStart)
    parts.push(`The client's start date (${fmtDate(outcome.hadStart)}) differs from the sheet's first day (${fmtDate(sheetStart)}); neither was changed.`);
  if (!outcome.stored) parts.push("The tracker rows could not be saved; press Refresh tracker on the client page.");
  parts.push("The app did not make this sheet, so Update sheet will refuse it until it is converted to the app's layout.");
  return { ok: true, message: parts.join(" ") };
}
