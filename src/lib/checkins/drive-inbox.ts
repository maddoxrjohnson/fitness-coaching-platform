/**
 * The Drive "Check-in inbox" poller. One `pollInbox` call is one pass: sign in, check both folders are private, import
 * each export zip in the inbox (oldest first), move each one that imported to "Done", and put Done zips older than 7
 * days in Drive's trash. A zip that did not import stays in the inbox and is tried again later, less often each time
 * (15 minutes doubling to 6 hours), or at once with `retryNow`. The outcome of every pass is saved as the inbox status,
 * which the dashboard shows ("Google sign-in expired" included). Nothing here reads or changes a client's chat beyond
 * the zips in these two folders.
 *
 * A pass killed at the function's limit saves nothing, so each import is recorded as cut off before it starts and the
 * record removed once it ends. A zip cut off before goes after the others; one cut off MAX_CUT_OFFS times is not tried
 * again (even with `retryNow`) until its content changes, so it cannot hold up the inbox, the tracker reads and the
 * alerts for ever.
 */
import { createHash, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { checkinImports, siteSettings } from "../../db/schema";
import type { Db } from "../../db/types";
import type { PhotoStore } from "../photos/store";
import { type GoogleSource, GoogleTokenExpired, googleFiles, printableError } from "../sheets/google-api";
import type { DriveClient, DriveFile, DrivePermission } from "./drive-client";
import { importExport } from "./import";
import { CUT_OFF, GIVEN_UP, MAX_CUT_OFFS, cutOffZips, failuresInARow, reasonOf, retryWaitMs } from "./inbox-attempts";
import { LEASE_MS, releaseLease, takeLease } from "./inbox-lease";
import { type InboxState, type InboxStatus, STATUS_KEY, getInboxStatus } from "./inbox-status";

export type InboxFolders = { inbox: string; done: string };

export type PollDeps = {
  db: Db;
  photoStore: PhotoStore;
  /** Signs in; throws `GoogleTokenExpired` when the refresh token is no longer accepted. */
  connect: () => Promise<DriveClient>;
  /** Null when the folders are not set up yet. */
  folders: InboxFolders | null;
  /** Accounts besides the owner that may have access to the folders (the app's service account). */
  allowedEmails: readonly string[];
  now?: () => Date;
  /** Ignore the retry wait for zips that did not import. */
  retryNow?: boolean;
  /** Checked between zips; a pass stops early (and still saves its status) once it returns true. */
  shouldStop?: () => boolean;
  /** Lease holder id; a long-running process passes one for its whole life, so it can take back a lease it left behind. */
  holder?: string;
  /**
   * The caller already holds the lease as `holder` (see `takeLease`) and releases it itself, so its other work after
   * the inbox (the server's tracker reads) runs under the same lease. The pass still renews it between zips.
   */
  leaseHeld?: boolean;
  /**
   * The largest zip this pass downloads (default MAX_ZIP_BYTES, the local runner's); the server passes
   * SERVER_MAX_ZIP_BYTES.
   */
  maxZipBytes?: number;
  /**
   * How long the lease lasts when taken or renewed (default LEASE_MS, the local runner's); the server passes
   * SERVER_LEASE_MS.
   */
  leaseMs?: number;
  /**
   * Time left before the pass must stop (the server's deadline; the local runner has none). A zip is downloaded only
   * when more than `zipTimeNeededMs` is left; otherwise the pass stops there and the zip waits for the next pass, with
   * no failure recorded and no back-off.
   */
  timeLeftMs?: () => number;
};

/**
 * The time a zip needs on the server before it is started: download, unzip, photo processing and saving. Assumed
 * conservatively at 1 MB a second (Drive in the same region downloads far faster; sharp is the slow part, a second or
 * so per full-size photo of a few MB) plus 30 s for the fixed work (sign-in already done: the checksum, the move to
 * Done, the database writes). 32 MB, today's largest export, needs 62 s; 200 MB, the server's limit, 230 s.
 */
const ZIP_FIXED_MS = 30_000;
const ZIP_MS_PER_MB = 1_000;
export const zipTimeNeededMs = (bytes: number): number => ZIP_FIXED_MS + Math.ceil(bytes / (1024 * 1024)) * ZIP_MS_PER_MB;
const MAX_ZIP_BYTES = 1024 * 1024 * 1024;
/** What the server downloads into a function's memory; today's largest export is about 32 MB. */
export const SERVER_MAX_ZIP_BYTES = 200 * 1024 * 1024;
const DONE_KEEP_MS = 7 * 86_400_000;
/** Set on a zip when it is moved to Done; only zips with it are ever purged. */
export const DONE_STAMP = "coachPlatformDoneAt";

const ZIP_TYPES = new Set(["application/zip", "application/x-zip-compressed", "application/x-zip"]);
const isZip = (f: DriveFile) => ZIP_TYPES.has(f.mimeType) || (/\.zip$/i.test(f.name) && !f.mimeType.startsWith("application/vnd.google-apps."));

/**
 * The two folder ids: saved by `scripts/set-up-checkin-inbox.ts` (disk) or imported into coach_settings (db; see
 * `googleStore`). Null if either is missing or empty, or both are the same.
 */
export async function loadInboxFolders(src: GoogleSource = {}): Promise<InboxFolders | null> {
  const { inboxFolderId: inbox, doneFolderId: done } = await googleFiles(src);
  // The same id twice would make the move a no-op and the purge run over the inbox.
  return inbox && done && inbox !== done ? { inbox, done } : null;
}

/** The files in the Google config directory that set-up saves the ids in, and `googleFiles` reads them from. */
export const inboxFolderFiles = { inbox: "checkin-inbox-folder-id", done: "checkin-done-folder-id" };

/** Who besides the owner can open the folder; empty when it is private. */
function extraAccess(perms: readonly DrivePermission[], allowed: readonly string[]): DrivePermission[] {
  const ok = new Set(allowed.map((e) => e.toLowerCase()));
  return perms.filter((p) => p.role !== "owner" && !(p.type === "user" && p.emailAddress && ok.has(p.emailAddress.toLowerCase())));
}

/** An error's text for the saved status, which the dashboard shows: no ids, and nothing of a failed query's values. */
const message = (e: unknown) => printableError(e).slice(0, 300);

async function saveStatus(db: Db, status: InboxStatus): Promise<void> {
  await db
    .insert(siteSettings)
    .values({ key: STATUS_KEY, value: status })
    .onConflictDoUpdate({ target: siteSettings.key, set: { value: status, updatedAt: new Date() } });
}

/** Why a zip over `maxBytes` was not downloaded: the local 1 GB text, or the server's smaller limit. */
function tooBigReason(maxBytes: number): string {
  if (maxBytes === MAX_ZIP_BYTES) return "The export is larger than 1 GB, the most the importer reads.";
  return `This export is over ${Math.floor(maxBytes / (1024 * 1024))} MB, too big for the server to import.`;
}

type FileOutcome = { imported: true } | { imported: false; reason: string } | "no_time";

const sameContent = (bytes: Uint8Array, file: DriveFile): boolean => {
  if (file.sha256 !== null) return createHash("sha256").update(bytes).digest("hex") === file.sha256;
  if (file.md5 !== null) return createHash("md5").update(bytes).digest("hex") === file.md5;
  return true;
};

async function processZip(deps: PollDeps, drive: DriveClient, folders: InboxFolders, file: DriveFile, now: Date): Promise<FileOutcome> {
  const { db } = deps;
  const { count, cutOffs, lastAt, reason } = await failuresInARow(db, file);
  if (cutOffs >= MAX_CUT_OFFS) return { imported: false, reason: GIVEN_UP };
  if (!deps.retryNow && lastAt && reason && now.getTime() - lastAt.getTime() < retryWaitMs(count)) return { imported: false, reason };
  const maxBytes = deps.maxZipBytes ?? MAX_ZIP_BYTES;
  if (file.size !== null && file.size > maxBytes) {
    const error = tooBigReason(maxBytes);
    await db.insert(checkinImports).values({ source: file.id, zipSha256: file.sha256 ?? "", status: "failed", startedAt: now, finishedAt: new Date(), error });
    return { imported: false, reason: error };
  }
  // An unknown size counts as the largest allowed.
  if (deps.timeLeftMs && deps.timeLeftMs() <= zipTimeNeededMs(file.size ?? maxBytes)) return "no_time";
  const bytes = await drive.download(file.id, maxBytes);
  if (!sameContent(bytes, file)) throw new Error("The downloaded export did not match Drive's checksum; it will be tried again.");
  // Recorded as cut off until the import ends, either way: only a pass killed mid-import leaves it (see MAX_CUT_OFFS).
  // Under the downloaded bytes' sha256, as the import's own rows are, so a hash Drive adds later still matches it.
  const [attempt] = await db
    .insert(checkinImports)
    .values({ source: file.id, zipSha256: createHash("sha256").update(bytes).digest("hex"), status: "failed", startedAt: now, finishedAt: now, error: CUT_OFF })
    .returning({ id: checkinImports.id });
  let result: Awaited<ReturnType<typeof importExport>>;
  try {
    result = await importExport(db, deps.photoStore, bytes, { source: file.id, exportedAt: file.createdTime, now });
  } finally {
    // A failed removal must not replace the import's own result or error; the record left then counts as one cut-off.
    await db
      .delete(checkinImports)
      .where(eq(checkinImports.id, attempt.id))
      .catch((e: unknown) => console.error("check-in import: could not remove the cut-off record", e instanceof Error ? e.name : typeof e));
  }
  if (result.status !== "imported") return { imported: false, reason: reasonOf(result.status, result.error ?? null) };
  // Drive has no conditional move: if the file changed since the download, leave it for the next pass.
  const current = await drive.file(file.id);
  // Drive can add a checksum a while after an upload, so compare only one both sides have.
  const changed =
    current.sha256 !== null && file.sha256 !== null ? current.sha256 !== file.sha256 : current.md5 !== null && file.md5 !== null ? current.md5 !== file.md5 : false;
  if (changed) throw new Error("An export changed in Drive while it was imported; it will be imported again.");
  await drive.move(file.id, folders.inbox, folders.done, { [DONE_STAMP]: now.toISOString() });
  return { imported: true };
}

/** Puts Done zips older than 7 days in the trash, only ones this poller moved there and whose import is on record. */
async function purgeDone(db: Db, drive: DriveClient, folders: InboxFolders, now: Date): Promise<number> {
  let purged = 0;
  for (const f of await drive.list(folders.done)) {
    const stamp = Date.parse(f.appProperties[DONE_STAMP] ?? "");
    if (!Number.isFinite(stamp) || now.getTime() - stamp < DONE_KEEP_MS) continue;
    const where = f.sha256 === null
      ? and(eq(checkinImports.source, f.id), eq(checkinImports.status, "imported"))
      : and(eq(checkinImports.source, f.id), eq(checkinImports.status, "imported"), eq(checkinImports.zipSha256, f.sha256));
    const [onRecord] = await db.select({ id: checkinImports.id }).from(checkinImports).where(where).limit(1);
    if (!onRecord) continue;
    await drive.trash(f.id);
    purged++;
  }
  return purged;
}

/**
 * One pass over the inbox. Returns the saved status, or null when another pass is already running (nothing saved;
 * never with `leaseHeld`).
 * Throws only when the status or the lease cannot be read or saved (a database error).
 */
export async function pollInbox(deps: PollDeps): Promise<InboxStatus | null> {
  const clock = deps.now ?? (() => new Date());
  const { db, folders } = deps;
  const started = clock();
  const previous = await getInboxStatus(db);
  const status: InboxStatus = {
    state: "ok",
    checkedAt: started.toISOString(),
    lastOkAt: previous?.lastOkAt ?? null,
    message: null,
    imported: 0,
    waiting: previous?.waiting ?? 0,
    reasons: previous?.reasons ?? [],
    otherFiles: previous?.otherFiles ?? 0,
    purged: 0,
    stoppedEarly: false,
    retries: previous?.retries ?? {},
  };
  const finish = async (state: InboxState, msg: string | null) => {
    status.state = state;
    status.message = msg;
    if (state === "ok") status.lastOkAt = status.checkedAt;
    await saveStatus(db, status);
    return status;
  };

  // The notice says how to set them up where this copy keeps them (inbox-notice.ts).
  if (!folders) return finish("not_set_up", "The Check-in inbox folders are not set up yet.");

  // A held lease is renewed between zips under its holder, so the caller must name it.
  if (deps.leaseHeld && !deps.holder) throw new Error("pollInbox: leaseHeld needs the holder that took the lease.");
  const holder = deps.holder ?? randomUUID();
  const leaseMs = deps.leaseMs ?? LEASE_MS;
  if (!deps.leaseHeld && !(await takeLease(db, holder, started, leaseMs))) return null;
  try {
    let drive: DriveClient;
    try {
      drive = await deps.connect();
    } catch (e) {
      if (e instanceof GoogleTokenExpired) {
        // The error's own message says how to renew where this copy keeps the sign-in (a command, or Settings).
        return finish("signin_expired", e.message);
      }
      return finish("error", `Could not sign in to Google: ${message(e)}`);
    }

    let files: DriveFile[];
    try {
      for (const [label, id] of [["Check-in inbox", folders.inbox], ["Done", folders.done]] as const) {
        const info = await drive.folder(id);
        if (!info.isFolder || info.trashed || !info.ownedByMe) {
          return finish("error", `The ${label} folder is missing, in the trash, or not owned by the coaching account; nothing was imported.`);
        }
        if (extraAccess(await drive.permissions(id), deps.allowedEmails).length > 0) {
          return finish("error", `The ${label} folder is shared with someone. Stop sharing it in Drive; nothing was imported.`);
        }
      }
      files = await drive.list(folders.inbox);
    } catch (e) {
      return finish("error", `Could not read the Check-in inbox: ${message(e)}`);
    }

    let zips = files.filter(isZip).sort((a, b) => a.createdTime.getTime() - b.createdTime.getTime() || a.id.localeCompare(b.id));
    // A zip whose last import was cut off may be cut off again, so the others go first. Only an order: if the
    // database cannot say, the zips go oldest first and each one's own check below meets the same error.
    const cutOff = await cutOffZips(db, zips).catch(() => new Set<string>());
    zips = [...zips.filter((z) => !cutOff.has(z.id)), ...zips.filter((z) => cutOff.has(z.id))];
    status.otherFiles = files.filter((f) => f.mimeType !== "application/vnd.google-apps.folder" && !isZip(f)).length;
    status.waiting = zips.length;
    // Waits after a thrown error (download, checksum, move): only for files still in the inbox.
    const inInbox = new Set(zips.map((z) => z.id));
    const retries: InboxStatus["retries"] = Object.fromEntries(Object.entries(status.retries).filter(([id]) => inInbox.has(id)));
    status.retries = retries;
    const reasons = new Set<string>();
    const problems: string[] = [];
    let stopped = false;
    for (const zip of zips) {
      if (deps.shouldStop?.()) {
        stopped = true;
        break;
      }
      const now = clock();
      if (!(await takeLease(db, holder, now, leaseMs))) {
        problems.push("Another pass took over the inbox while this one ran; this pass stopped.");
        stopped = true;
        break;
      }
      const retry = retries[zip.id];
      if (!deps.retryNow && retry && now.getTime() - Date.parse(retry.lastAt) < retryWaitMs(retry.count)) {
        problems.push(retry.problem);
        continue;
      }
      try {
        const outcome = await processZip(deps, drive, folders, zip, now);
        if (outcome === "no_time") {
          stopped = true;
          break;
        }
        delete retries[zip.id];
        if (outcome.imported) {
          status.imported++;
          status.waiting--;
        } else {
          reasons.add(outcome.reason);
        }
      } catch (e) {
        // Our own deadline cut this zip short (a server pass's call timeouts end at its hard end): not the zip's fault,
        // so no back-off; it stays in the inbox for the next pass, as "no_time" does.
        if (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError") && deps.shouldStop?.()) {
          stopped = true;
          break;
        }
        const problem = message(e);
        retries[zip.id] = { count: (retry?.count ?? 0) + 1, lastAt: now.toISOString(), problem };
        problems.push(problem);
      }
    }
    if (stopped) reasons.add("The last pass stopped before trying every export.");
    status.reasons = [...reasons];
    status.stoppedEarly = stopped;

    if (!stopped && !deps.shouldStop?.()) {
      try {
        status.purged = await purgeDone(db, drive, folders, clock());
      } catch (e) {
        problems.push(`Could not empty the Done folder: ${message(e)}`);
      }
    }
    if (problems.length > 0) {
      const more = problems.length > 1 ? ` (and ${problems.length - 1} more)` : "";
      return finish("error", `${problems[0]}${more}`);
    }
    return finish("ok", null);
  } finally {
    if (!deps.leaseHeld) await releaseLease(db, holder);
  }
}
