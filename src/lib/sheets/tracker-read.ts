import { eq, isNotNull } from "drizzle-orm";
import { auditLog, clients, trackerDays } from "../../db/schema";
import type { Db } from "../../db/types";
import { isUuid } from "../../db/uuid";
import type { InboxStatus } from "../checkins/inbox-status";
import type { GoogleApi } from "./google-api-type";
import { errorFields } from "../log/error-fields";
import { GoogleTokenExpired, errorReason } from "./google-api";
import { parseTrackerRows, TRACKER_RANGE, type TrackerDay } from "./tracker";

/**
 * `saved` is false when a newer read was already saved: not a failure, the stored rows are simply newer than this read.
 * `notStarted`: the tracker has no dates because the sheet's start date is not set yet (a draft not yet started).
 */
type TrackerReadResult = { ok: true; saved: boolean; days: number; ignored: number; message: string } | { ok: false; message: string; notStarted?: true };

const SHEETS = "https://sheets.googleapis.com/v4/spreadsheets";

const QUERY = new URLSearchParams({ ranges: TRACKER_RANGE, majorDimension: "ROWS", valueRenderOption: "UNFORMATTED_VALUE", dateTimeRenderOption: "SERIAL_NUMBER" });

/** The one GET that reads a sheet's Daily Tracker: unformatted values, dates as serials. */
export const trackerReadUrl = (fileId: string) => `${SHEETS}/${fileId}/values:batchGet?${QUERY}`;

/** The tab's rows from a `trackerReadUrl` response. */
export const trackerValues = (body: unknown): unknown[][] => (body as { valueRanges?: { values?: unknown[][] }[] }).valueRanges?.[0]?.values ?? [];

type StoreOutcome = "saved" | "gone" | "moved" | "newer";

/**
 * Replaces the client's stored tracker rows with `days`, inside the caller's transaction: locks the client row, and
 * saves only if it still points at `fileId` and no read newer than `now` is saved. Throws on a database failure (its
 * text can quote the rows' values).
 */
export async function storeTrackerRows(tx: Db, clientId: string, fileId: string, days: readonly TrackerDay[], ignored: number, now: Date): Promise<StoreOutcome> {
  const [locked] = await tx.select({ sheetFileId: clients.sheetFileId, readAt: clients.trackerReadAt }).from(clients).where(eq(clients.id, clientId)).for("update");
  if (!locked) return "gone";
  if (locked.sheetFileId !== fileId) return "moved";
  if (locked.readAt && locked.readAt > now) return "newer";
  await tx.delete(trackerDays).where(eq(trackerDays.clientId, clientId));
  await tx.insert(trackerDays).values(days.map((d) => ({ ...d, clientId })));
  await tx.update(clients).set({ trackerReadAt: now, trackerIgnoredCells: ignored }).where(eq(clients.id, clientId));
  return "saved";
}

/**
 * Reads the client sheet's Daily Tracker and replaces the stored copy. One GET; the app never writes to the sheet.
 * `connect` signs in to Google and is called only once the database says there is a sheet to read. A read that fails
 * in any way leaves the stored rows as they were. `now` is the read's start, so a slower read that started first can
 * never overwrite a newer one. `audited` records a saved read in the audit log, together with its rows (counts only,
 * never an entry).
 */
export async function readTracker(db: Db, connect: () => Promise<GoogleApi>, clientId: string, now: Date, { audited = false } = {}): Promise<TrackerReadResult> {
  if (!isUuid(clientId)) return { ok: false, message: "That client no longer exists." };
  const [row] = await db.select({ sheetFileId: clients.sheetFileId }).from(clients).where(eq(clients.id, clientId)).limit(1);
  if (!row) return { ok: false, message: "That client no longer exists." };
  const fileId = row.sheetFileId;
  if (!fileId) return { ok: false, message: "This client has no sheet yet, so there is no tracker to read." };

  // Outside the try below, so an expired sign-in reaches the caller as itself.
  const api = await connect();

  let days: TrackerDay[];
  let ignored: number;
  try {
    ({ days, ignored } = parseTrackerRows(trackerValues(await api("GET", trackerReadUrl(fileId)))));
  } catch (e) {
    if (e instanceof GoogleTokenExpired) throw e;
    // The cron pass only counts a refusal, so its log line is the one place that says why. The status alone (see
    // apiWithToken): Google's own text can name the file's owner.
    const status = e instanceof Error ? / -> (\d{3})\b/.exec(e.message)?.[1] : undefined;
    console.error("tracker not read from Google", { ...errorFields(e), ...(status && { status }) });
    return { ok: false, message: `The tracker could not be read, so the last numbers stay (${errorReason(e)}).` };
  }
  if (days.length === 0) return { ok: false, notStarted: true, message: "The tracker has no dates: the start date is not set in the sheet. The last numbers stay." };

  let outcome: StoreOutcome;
  try {
    outcome = await db.transaction(async (tx) => {
      const stored = await storeTrackerRows(tx, clientId, fileId, days, ignored, now);
      if (audited && stored === "saved") await tx.insert(auditLog).values({ action: "tracker.read", entity: "client", entityId: clientId, meta: { days: days.length, ignored } });
      return stored;
    });
  } catch (e) {
    // A failed insert's error quotes the row's values, so its text is left out.
    console.error("tracker rows not saved", errorFields(e));
    return { ok: false, message: "The tracker was read but could not be saved, so the last numbers stay." };
  }
  if (outcome === "gone") return { ok: false, message: "That client no longer exists." };
  if (outcome === "moved") return { ok: false, message: "The client's sheet changed while this ran, so this read was not saved." };
  if (outcome === "newer") return { ok: true, saved: false, days: days.length, ignored, message: "A newer read of the tracker is already saved." };
  return { ok: true, saved: true, days: days.length, ignored, message: "Tracker read." };
}

/** The coach's Refresh button: a read, audited when it saves. */
export const refreshTracker = (db: Db, connect: () => Promise<GoogleApi>, clientId: string, now: Date): Promise<TrackerReadResult> =>
  readTracker(db, connect, clientId, now, { audited: true });

/** Whether the runner reads trackers after an inbox pass: not when no pass ran (another one is running), the sign-in has expired, or it is stopping. */
export const shouldReadTrackers = (status: InboxStatus | null, stopping: boolean): boolean => status !== null && status.state !== "signin_expired" && !stopping;

export type TrackerPass = { read: number; notStarted: number; refused: number; failed: number; notTried: number; signInExpired: boolean };

/**
 * Reads the tracker of every client with a sheet, one at a time, signing in once. One client's failure never stops
 * the others; an expired sign-in or `shouldStop` ends the pass, and the rest count as not tried. A tracker with no
 * dates yet (start date not set) counts as not started, not refused. Returns counts only.
 */
export async function readAllTrackers(db: Db, connect: () => Promise<GoogleApi>, clock: () => Date = () => new Date(), shouldStop: () => boolean = () => false): Promise<TrackerPass> {
  const rows = await db.select({ id: clients.id }).from(clients).where(isNotNull(clients.sheetFileId)).orderBy(clients.id);
  const pass: TrackerPass = { read: 0, notStarted: 0, refused: 0, failed: 0, notTried: 0, signInExpired: false };
  let api: GoogleApi | null = null;
  const signIn = async () => (api ??= await connect());
  for (const [i, { id }] of rows.entries()) {
    if (pass.signInExpired || shouldStop()) {
      pass.notTried = rows.length - i;
      break;
    }
    try {
      const result = await readTracker(db, signIn, id, clock());
      if (result.ok) pass.read++;
      else if (result.notStarted) pass.notStarted++;
      else pass.refused++;
    } catch (e) {
      if (e instanceof GoogleTokenExpired) pass.signInExpired = true;
      else console.error("tracker read failed", errorFields(e));
      pass.failed++;
    }
  }
  return pass;
}
