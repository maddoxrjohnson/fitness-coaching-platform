import { readdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { and, count, countDistinct, eq, inArray, isNull, ne, or, type SQL, sql } from "drizzle-orm";
import {
  applications,
  auditLog,
  checkinImports,
  checkinMessages,
  checkins,
  checkouts,
  clients,
  intakes,
  payments,
  photos,
  planVersions,
  subscriptions,
} from "../../db/schema";
import type { Db } from "../../db/types";
import { lockEmail } from "../applications/convert";
import { OPEN_CHECKOUT_TTL_MS } from "../billing/checkout";
import { billingState } from "../billing/state";
import { sameName } from "../checkins/export-sort";
import { localDate } from "../checkins/schedule";
import { isCoachOnly, isDemo } from "../demo";
import { normalName } from "./confirm-name";
import { SWEEP_MIN_AGE_MS } from "./sweep";
import type { PhotoStore } from "../photos/store";

/**
 * Where convertClientSheet saved its `convert-<clientId>-*.json` backups (scripts/convert-dry-run.ts, since removed)
 * before they moved into the database (the `sheet_backups` table, which deleting the client empties through its
 * cascade); kept so old local files are still removed with their client.
 */
export const DEFAULT_BACKUP_DIR = join(homedir(), ".local", "share", "coach-platform", "backups");

/**
 * The backups folder the app's delete and sweep look in: none on the coach-only copy, which has no local disk and where
 * no conversion ever writes one, so they skip backups entirely.
 */
export const appBackupDir = (): string | null => (isCoachOnly() ? null : DEFAULT_BACKUP_DIR);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type DeletionCounts = {
  checkins: number;
  messages: number;
  /** Photos only this client's messages refer to; one another client's message shares is kept. */
  photos: number;
  planVersions: number;
  applications: number;
  checkouts: number;
  /** Intake forms with their signed waivers: linked to the client, or sent for one of their checkouts. */
  intakes: number;
  /** Payments kept for tax records, with nothing about the person. */
  paymentsKept: number;
};

export type DeletionPreview =
  | { ok: true; name: string; counts: DeletionCounts; sheetFileId: string | null; refusals: string[] }
  | { ok: false; message: string };

const GONE = "That client no longer exists.";
const DEMO = "Nobody can be deleted in the shared demo.";
const LIVE_PLAN = "This person has a monthly plan that has not ended. Cancel it in Stripe first, then delete them.";
const PENDING = "A bank payment from this person is still settling. Wait for Stripe to say it was paid or failed.";
const STARTED = "This person started a checkout in the last 2 days and may still be paying. Try again in an hour. If this still shows then, try again once 2 days have passed.";

/** Unlinked rows with this email, or none when there is no email. */
const sameEmail = (column: typeof applications.email | typeof checkouts.email, email: string | null) =>
  email ? sql`lower(${column}) = lower(${email})` : sql`false`;

/** The client's checkouts: linked to them, or not linked to anyone and under their email. */
const clientCheckouts = (clientId: string, email: string | null) =>
  or(eq(checkouts.clientId, clientId), and(isNull(checkouts.clientId), sameEmail(checkouts.email, email)));

/** The client's applications: linked to them, or not linked to anyone and under their email. */
const clientApplications = (clientId: string, email: string | null) =>
  or(eq(applications.clientId, clientId), and(isNull(applications.clientId), sameEmail(applications.email, email)));

type ClientRow = {
  id: string;
  displayName: string;
  email: string | null;
  timezone: string;
  paidThrough: string | null;
  billingLapsed: boolean;
  sheetFileId: string | null;
  whatsappName: string | null;
};

/**
 * Whether any of the client's monthly subscriptions may still charge them: one named by a payment or a subscription
 * row that billingState would not call ended. A subscription with no row counts as active, as it does for billing.
 * Every subscription is checked, not only the current one, so an older plan left running is caught too.
 */
async function hasLivePlan(tx: Db, c: ClientRow, now: Date): Promise<boolean> {
  const paid = await tx
    .selectDistinct({ id: payments.stripeSubscriptionId })
    .from(payments)
    .where(and(eq(payments.clientId, c.id), eq(payments.kind, "monthly")));
  const rows = await tx.select().from(subscriptions).where(eq(subscriptions.clientId, c.id));
  const ids = new Set([...paid.map((p) => p.id).filter((id): id is string => Boolean(id)), ...rows.map((r) => r.stripeSubscriptionId)]);
  const today = localDate(now, c.timezone);
  for (const id of ids) {
    const row = rows.find((r) => r.stripeSubscriptionId === id) ?? (await tx.select().from(subscriptions).where(eq(subscriptions.stripeSubscriptionId, id)))[0];
    const state = billingState(
      { plan: "monthly", paidThrough: c.paidThrough, billingLapsed: c.billingLapsed, subscription: row ? { status: row.status, endsOn: row.endsOn } : null },
      today,
    );
    if (state.kind !== "ended") return true;
  }
  // A monthly payment with no subscription id on it cannot be checked, so it counts as live too.
  const [unknown] = await tx
    .select({ n: count() })
    .from(payments)
    .where(and(eq(payments.clientId, c.id), eq(payments.kind, "monthly"), isNull(payments.stripeSubscriptionId)));
  return (unknown?.n ?? 0) > 0;
}

async function refusalsFor(tx: Db, c: ClientRow, now: Date): Promise<string[]> {
  const refusals: string[] = [];
  if (isDemo()) refusals.push(DEMO);
  if (await hasLivePlan(tx, c, now)) refusals.push(LIVE_PLAN);
  const refusal = await checkoutRefusal(tx, clientCheckouts(c.id, c.email), now);
  if (refusal) refusals.push(refusal);
  return refusals;
}

/**
 * Why the person's checkouts stop a delete: a pending one (a bank payment settling), an open one younger than
 * OPEN_CHECKOUT_TTL_MS, whose Stripe session may still be paid, or a waitlist entry paying through its offer (a session
 * stored on it, cleared when it expires or fails). Deleting any of them would leave a payment the webhook can no longer
 * match to anyone.
 */
// The cut-off goes in as ISO text: postgres-js cannot bind a raw Date inside a sql`` template (PGlite can, so tests miss it).
async function checkoutRefusal(tx: Db, where: SQL | undefined, now: Date): Promise<string | null> {
  const [row] = await tx
    .select({
      pending: sql<number>`count(*) filter (where ${checkouts.status} = 'pending')`.mapWith(Number),
      young: sql<number>`count(*) filter (where (${checkouts.status} = 'open' and ${checkouts.createdAt} > ${new Date(now.getTime() - OPEN_CHECKOUT_TTL_MS).toISOString()}::timestamptz) or (${checkouts.status} = 'waitlist' and ${checkouts.stripeSessionId} is not null))`.mapWith(Number),
    })
    .from(checkouts)
    .where(where);
  if ((row?.pending ?? 0) > 0) return PENDING;
  if ((row?.young ?? 0) > 0) return STARTED;
  return null;
}

async function countsFor(tx: Db, c: ClientRow): Promise<DeletionCounts> {
  const n = async (q: Promise<{ n: number }[]>) => (await q)[0]?.n ?? 0;
  const otherClients = tx
    .select({ sha: checkinMessages.photoSha256 })
    .from(checkinMessages)
    .where(and(ne(checkinMessages.clientId, c.id), sql`${checkinMessages.photoSha256} is not null`));
  return {
    checkins: await n(tx.select({ n: count() }).from(checkins).where(eq(checkins.clientId, c.id))),
    messages: await n(tx.select({ n: count() }).from(checkinMessages).where(eq(checkinMessages.clientId, c.id))),
    photos: await n(
      tx
        .select({ n: countDistinct(checkinMessages.photoSha256) })
        .from(checkinMessages)
        .where(and(eq(checkinMessages.clientId, c.id), sql`${checkinMessages.photoSha256} not in (${otherClients})`)),
    ),
    planVersions: await n(tx.select({ n: count() }).from(planVersions).where(eq(planVersions.clientId, c.id))),
    applications: await n(tx.select({ n: count() }).from(applications).where(clientApplications(c.id, c.email))),
    checkouts: await n(tx.select({ n: count() }).from(checkouts).where(clientCheckouts(c.id, c.email))),
    intakes: await n(
      tx
        .select({ n: count() })
        .from(intakes)
        .where(or(eq(intakes.clientId, c.id), inArray(intakes.checkoutId, tx.select({ id: checkouts.id }).from(checkouts).where(clientCheckouts(c.id, c.email))))),
    ),
    paymentsKept: await n(tx.select({ n: count() }).from(payments).where(eq(payments.clientId, c.id))),
  };
}

const clientColumns = {
  id: clients.id,
  displayName: clients.displayName,
  email: clients.email,
  timezone: clients.timezone,
  paidThrough: clients.paidThrough,
  billingLapsed: clients.billingLapsed,
  sheetFileId: clients.sheetFileId,
  whatsappName: clients.whatsappName,
};

/** What deleting the client would remove, for the confirm screen, and why it cannot be done now (if it cannot). */
export async function deletionPreview(db: Db, clientId: string, now: Date = new Date()): Promise<DeletionPreview> {
  if (!UUID.test(clientId)) return { ok: false, message: GONE };
  const [c] = await db.select(clientColumns).from(clients).where(eq(clients.id, clientId));
  if (!c) return { ok: false, message: GONE };
  return { ok: true, name: c.displayName, counts: await countsFor(db, c), sheetFileId: c.sheetFileId, refusals: await refusalsFor(db, c, now) };
}

/** Files on this computer left after the database part: removed now, or still there because removing them failed. */
export type Leftovers = { photoFilesRemoved: number; backupsRemoved: number; notRemoved: number };

export type DeleteResult = { ok: true; counts: DeletionCounts; sheetFileId: string | null; leftovers: Leftovers } | { ok: false; message: string };

export type FileOptions = {
  /** Opened only when there are photo files to remove; a failure to open counts every one of them as not removed. */
  photoStore: () => Promise<PhotoStore>;
  /** DEFAULT_BACKUP_DIR when left out; null skips backups (the server has no backups folder). */
  backupDir?: string | null;
};

/**
 * An import run that names this client: its review's unmatched senders include their WhatsApp name or their display name
 * (compared as the importer compares senders), or it lists them.
 */
function namesClient(review: unknown, clientId: string, names: (string | null)[]): boolean {
  const known = names.filter((n): n is string => Boolean(n));
  if (!Array.isArray(review)) return false;
  return review.some((item) => {
    if (!item || typeof item !== "object") return false;
    const { senders, clientIds } = item as { senders?: unknown; clientIds?: unknown };
    if (Array.isArray(clientIds) && clientIds.includes(clientId)) return true;
    return Array.isArray(senders) && senders.some((s) => typeof s === "string" && known.some((n) => sameName(s, n)));
  });
}

/**
 * Deletes a client and everything about them, in one transaction: their applications (linked, or unlinked under their
 * email), checkouts (the same: paid ones and open ones whose session has expired), the client row, which cascades to
 * plan versions and changes, check-ins, tracker days, client weeks, the imported plan log, schedules and exceptions,
 * messages, subscriptions and sheet backups, and the import runs that name them. A successful import run is kept but unlinked and
 * emptied (its Drive id and zip hash stay, so the inbox still trashes that zip from Done after 7 days); a failed one,
 * and one that waited for a client and names them, is deleted. Payments are kept with `client_id` set to null. Photos
 * no other message refers to are deleted. The audit row holds the client id and the counts only.
 *
 * Refused in the demo, while a monthly plan may still charge them, while a bank payment is settling, while a checkout
 * they started may still be paid (an open one under 48 hours old: normally Stripe's
 * expiry event deletes it within the hour, and this covers a lost one), or when `confirmName` is not their
 * name. Locks in the order the webhook and convert use (checkout and application rows, the email lock, the client row),
 * so a payment or conversion at the same moment either lands first and is refused or found here, or waits and then
 * finds nobody. Only the rows locked here are deleted.
 *
 * After the commit it removes the files: those photos' (full and view) and any conversion backups left on disk. A file that cannot
 * be removed, or a photo file changed within the last hour, is counted, not an error; sweepOrphanFiles (./sweep.ts)
 * removes it later.
 */
export async function deleteClient(db: Db, clientId: string, confirmName: string, opts: FileOptions, now: Date = new Date()): Promise<DeleteResult> {
  if (isDemo()) return { ok: false, message: DEMO };
  if (!UUID.test(clientId)) return { ok: false, message: GONE };
  const [first] = await db.select({ email: clients.email }).from(clients).where(eq(clients.id, clientId));
  if (!first) return { ok: false, message: GONE };

  const outcome = await db.transaction(async (tx) => {
    const lockedCheckouts = await tx.select({ id: checkouts.id }).from(checkouts).where(clientCheckouts(clientId, first.email)).for("update");
    const lockedApps = await tx.select({ id: applications.id }).from(applications).where(clientApplications(clientId, first.email)).for("update");
    if (first.email) await lockEmail(tx, first.email);
    const [c] = await tx.select(clientColumns).from(clients).where(eq(clients.id, clientId)).for("update");
    if (!c) return { ok: false as const, message: GONE };
    // The email decides which unlinked rows go; one changed since it was read would leave them unlocked.
    if ((c.email ?? "").toLowerCase() !== (first.email ?? "").toLowerCase()) return { ok: false as const, message: "This person's details just changed. Try again." };
    const refusals = await refusalsFor(tx, c, now);
    if (refusals.length > 0) return { ok: false as const, message: refusals[0] };
    if (normalName(confirmName) !== normalName(c.displayName)) return { ok: false as const, message: "Type the person's name exactly as shown to confirm." };

    const counts = await countsFor(tx, c);
    const hashes = await tx
      .selectDistinct({ sha: checkinMessages.photoSha256 })
      .from(checkinMessages)
      .where(and(eq(checkinMessages.clientId, clientId), sql`${checkinMessages.photoSha256} is not null`));
    if (lockedApps.length > 0) await tx.delete(applications).where(inArray(applications.id, lockedApps.map((a) => a.id)));
    // The refusals above saw no pending and no young open checkout, and the rows are locked, so these are paid or expired.
    if (lockedCheckouts.length > 0) await tx.delete(checkouts).where(inArray(checkouts.id, lockedCheckouts.map((r) => r.id)));
    await tx
      .update(checkinImports)
      .set({ clientId: null, review: [], counts: {}, error: null })
      .where(and(eq(checkinImports.clientId, clientId), eq(checkinImports.status, "imported")));
    await tx.delete(checkinImports).where(eq(checkinImports.clientId, clientId));
    const waiting = await tx
      .select({ id: checkinImports.id, review: checkinImports.review })
      .from(checkinImports)
      .where(and(isNull(checkinImports.clientId), ne(checkinImports.status, "imported")));
    const naming = waiting.filter((r) => namesClient(r.review, clientId, [c.whatsappName, c.displayName])).map((r) => r.id);
    if (naming.length > 0) await tx.delete(checkinImports).where(inArray(checkinImports.id, naming));
    await tx.delete(clients).where(eq(clients.id, clientId));
    const shas = hashes.map((h) => h.sha).filter((s): s is string => Boolean(s));
    const gone =
      shas.length === 0
        ? []
        : await tx
            .delete(photos)
            .where(and(inArray(photos.sha256, shas), sql`not exists (select 1 from ${checkinMessages} where ${checkinMessages.photoSha256} = ${photos.sha256})`))
            .returning({ sha256: photos.sha256, ext: photos.ext });
    await tx.insert(auditLog).values({ action: "person.delete", entity: "client", entityId: clientId, meta: counts });
    return { ok: true as const, counts, sheetFileId: c.sheetFileId, gone };
  });
  if (!outcome.ok) return outcome;
  return { ok: true, counts: outcome.counts, sheetFileId: outcome.sheetFileId, leftovers: await removeFiles(db, clientId, outcome.gone, opts) };
}

/**
 * Removes the deleted photos' files and the client's conversion backups. A photo that has a row again (the same photo
 * imported since for someone else) is left alone. Each file that cannot be removed is counted in `notRemoved`.
 */
async function removeFiles(db: Db, clientId: string, refs: { sha256: string; ext: "jpg" | "png" }[], opts: FileOptions): Promise<Leftovers> {
  const out: Leftovers = { photoFilesRemoved: 0, backupsRemoved: 0, notRemoved: 0 };
  const back = refs.length === 0 ? [] : await db.select({ sha: photos.sha256 }).from(photos).where(inArray(photos.sha256, refs.map((r) => r.sha256)));
  const toRemove = refs.filter((r) => !back.some((b) => b.sha === r.sha256));
  if (toRemove.length > 0) {
    let store: PhotoStore | null = null;
    try {
      store = await opts.photoStore();
    } catch {
      out.notRemoved += toRemove.length;
    }
    if (store) {
      for (const ref of toRemove) {
        try {
          // A file changed within the last hour may be in use by an import that has not committed yet; the sweep
          // removes it later if it is still unreferenced, so it counts as not removed.
          if (await store.remove(ref, { minAgeMs: SWEEP_MIN_AGE_MS })) out.photoFilesRemoved += 1;
          else out.notRemoved += 1;
        } catch {
          out.notRemoved += 1;
        }
      }
    }
  }

  const dir = opts.backupDir === undefined ? DEFAULT_BACKUP_DIR : opts.backupDir;
  if (dir === null) return out;
  let names: string[] = [];
  try {
    names = await readdir(/* turbopackIgnore: true */ dir);
  } catch (e) {
    // No backups folder means no backups; any other failure leaves an unknown number, counted as one.
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") out.notRemoved += 1;
  }
  for (const name of names.filter((f) => f.startsWith(`convert-${clientId}-`) && f.endsWith(".json"))) {
    try {
      await rm(join(/* turbopackIgnore: true */ dir, name));
      out.backupsRemoved += 1;
    } catch {
      out.notRemoved += 1;
    }
  }
  return out;
}

export type DeleteApplicationResult = { ok: true; applications: number; checkouts: number } | { ok: false; message: string };

/**
 * Deletes an applicant who never became a client: this application, any other unlinked one with the same email, and
 * that email's open (unpaid) checkouts and waitlist entries (with their intakes). Refused in the demo, for an application linked to a client (delete the client
 * instead), while a bank payment under the email is settling, while a checkout under it may still be paid, and when
 * `confirmName` is not the application's name. Locks and deletes as deleteClient does.
 */
export async function deleteApplication(db: Db, applicationId: string, confirmName: string, now: Date = new Date()): Promise<DeleteApplicationResult> {
  if (isDemo()) return { ok: false, message: DEMO };
  const missing = { ok: false as const, message: "That application no longer exists." };
  if (!UUID.test(applicationId)) return missing;
  const [first] = await db.select({ email: applications.email }).from(applications).where(eq(applications.id, applicationId));
  if (!first) return missing;
  return db.transaction(async (tx): Promise<DeleteApplicationResult> => {
    const unlinkedCheckouts = and(isNull(checkouts.clientId), sameEmail(checkouts.email, first.email));
    const lockedCheckouts = await tx.select({ id: checkouts.id, status: checkouts.status }).from(checkouts).where(unlinkedCheckouts).for("update");
    const lockedApps = await tx
      .select({ id: applications.id })
      .from(applications)
      .where(or(eq(applications.id, applicationId), and(isNull(applications.clientId), sameEmail(applications.email, first.email))))
      .for("update");
    await lockEmail(tx, first.email);
    const [app] = await tx.select().from(applications).where(eq(applications.id, applicationId));
    if (!app) return missing;
    if (app.email.toLowerCase() !== first.email.toLowerCase()) return { ok: false, message: "This application just changed. Try again." };
    if (app.clientId) return { ok: false, message: "This application belongs to a client. Delete the client instead, from their Check-in settings." };
    const refusal = await checkoutRefusal(tx, unlinkedCheckouts, now);
    if (refusal) return { ok: false, message: refusal };
    if (normalName(confirmName) !== normalName(app.name)) return { ok: false, message: "Type the applicant's name exactly as shown to confirm." };

    const apps = await tx
      .delete(applications)
      .where(and(inArray(applications.id, lockedApps.map((a) => a.id)), isNull(applications.clientId)))
      .returning({ id: applications.id });
    // Locked, and the refusal saw none pending or young, so these open ones have expired; a paid one is never unlinked.
    // A waitlist entry is the same person's unpaid details, so it goes too.
    const open = lockedCheckouts.filter((r) => r.status === "open" || r.status === "waitlist").map((r) => r.id);
    const gone = open.length === 0 ? [] : await tx.delete(checkouts).where(inArray(checkouts.id, open)).returning({ id: checkouts.id });
    const result = { applications: apps.length, checkouts: gone.length };
    await tx.insert(auditLog).values({ action: "application.delete", entity: "application", entityId: app.id, meta: result });
    return { ok: true, ...result };
  });
}
