/**
 * The server's check-in pass (coach project; `/api/cron/coach` every 15 minutes, and "Check inbox now"): the Drive
 * inbox, then every client's Daily Tracker, then a daily look at each sheet itself, then the coach alerts email, the whole pass under the inbox lease, so the cron and the button never
 * run at once. Google and the folder ids come from the database (`googleStore` "db"); photos go to this copy's photo
 * store. Returns counts only, never a name, file or id. The local runner (`scripts/checkin-inbox.ts`) is separate.
 */
import { randomUUID } from "node:crypto";
import type { Db } from "../../db/types";
import { type AlertsOutcome, runAlerts } from "../alerts/run";
import { ALERTS_CHECK_FAILED, googleAlertSender } from "../alerts/send";
import { patchAlertsState } from "../alerts/state";
import { paymentCustomer } from "../billing/stripe";
import { coachOrigin } from "../google/env";
import { errorFields } from "../log/error-fields";
import { openPhotoStore } from "../photos/open-store";
import type { PhotoStore } from "../photos/store";
import type { GoogleApi } from "../sheets/google-api-type";
import { GoogleTokenExpired, NOT_CONNECTED_MESSAGE, accessToken, loadGoogleApi, serviceAccountEmails } from "../sheets/google-api";
import { type SheetLookPass, lookAtSheets } from "../sheets/sheet-looks";
import { type TrackerPass, readAllTrackers, shouldReadTrackers } from "../sheets/tracker-read";
import { type DriveClient, driveWithToken } from "./drive-client";
import { type InboxFolders, SERVER_MAX_ZIP_BYTES, loadInboxFolders, pollInbox } from "./drive-inbox";
import { SERVER_LEASE_MS, releaseLease, takeLease } from "./inbox-lease";
import type { InboxState } from "./inbox-status";

export type CoachPassDeps = {
  db: Db;
  photoStore: PhotoStore;
  /** Signs in to Drive; throws `GoogleTokenExpired` (or `GoogleNotConnected`) when there is no usable connection. */
  connectDrive: () => Promise<DriveClient>;
  /** Signs in for the tracker reads, and again for the daily look at the sheets; called only once there is a sheet to read. */
  connectSheets: () => Promise<GoogleApi>;
  /** Null when the folder ids are not set up yet. */
  folders: InboxFolders | null;
  allowedEmails: readonly string[];
  /**
   * Between zips and between clients, the pass stops once the clock reaches this, and a zip starts only when the time
   * left to it covers the zip's size (`zipTimeNeededMs`).
   */
  deadline: Date;
  now?: () => Date;
  /** Ignore the retry wait for exports that did not import (the button). */
  retryNow?: boolean;
  /** Default SERVER_MAX_ZIP_BYTES. */
  maxZipBytes?: number;
  /** The coach alerts (`runAlerts` with the real sender), run last; left out, no alerts run. */
  alerts?: (db: Db, now: Date) => Promise<AlertsOutcome>;
};

export type CoachPassResult =
  | { ran: false }
  | {
      ran: true;
      inbox: { state: InboxState; imported: number; waiting: number; stoppedEarly: boolean; notConnected: boolean };
      /** Null when the trackers were not read this pass (sign-in expired, stopped at the deadline, or a database error). */
      trackers: TrackerPass | null;
      /** Null when the sheets were not looked at (for the trackers' reasons); all zeros when none was due today. */
      sheets: SheetLookPass | null;
      /** Null when the alerts did not run (none configured, stopped at the deadline, lease lost, or they failed). */
      alerts: AlertsOutcome | null;
    };

/** The server's inbox is on only where INBOX_ENABLED is exactly "1" (production); the dev copy never imports real zips. */
export const inboxEnabled = (env: Record<string, string | undefined> = process.env): boolean => env.INBOX_ENABLED === "1";

/**
 * The real pass's deps on the coach copy: Google and the folder ids from the database (the caller checks `googleStore`
 * is "db"), this copy's photo store (Blob there). The ids are read for each pass, so importing them needs no redeploy.
 */
export async function serverPassDeps(db: Db, opts: { deadline: Date; until: Date; retryNow?: boolean }): Promise<CoachPassDeps> {
  // `until` is the hard end, a little before the function's limit: no Google call runs past it.
  const limits = { until: opts.until };
  return {
    db,
    photoStore: await openPhotoStore(),
    connectDrive: async () => driveWithToken(await accessToken({ db }), limits),
    connectSheets: () => loadGoogleApi({ db }, limits),
    folders: await loadInboxFolders({ db }),
    allowedEmails: await serviceAccountEmails({ db }),
    deadline: opts.deadline,
    retryNow: opts.retryNow,
    // The origin is read here, so a missing COACH_URL fails only the alerts (logged), not the pass.
    alerts: (alertDb, now) => runAlerts({ db: alertDb, now, send: googleAlertSender(alertDb, limits), origin: coachOrigin(), paymentCustomer }),
  };
}

/**
 * One pass. `{ ran: false }` when another pass holds the lease (nothing read or saved). Throws only when the lease or
 * the inbox status cannot be read or saved (a database error); the lease is released either way.
 */
export async function runCoachPass(deps: CoachPassDeps): Promise<CoachPassResult> {
  const clock = deps.now ?? (() => new Date());
  const { db } = deps;
  const shouldStop = () => clock().getTime() >= deps.deadline.getTime();
  const holder = randomUUID();
  if (!(await takeLease(db, holder, clock(), SERVER_LEASE_MS))) return { ran: false };
  try {
    const status = await pollInbox({
      db,
      photoStore: deps.photoStore,
      connect: deps.connectDrive,
      folders: deps.folders,
      allowedEmails: deps.allowedEmails,
      now: clock,
      retryNow: deps.retryNow,
      shouldStop,
      holder,
      leaseHeld: true,
      maxZipBytes: deps.maxZipBytes ?? SERVER_MAX_ZIP_BYTES,
      leaseMs: SERVER_LEASE_MS,
      timeLeftMs: () => deps.deadline.getTime() - clock().getTime(),
    });
    if (!status) return { ran: false }; // not with leaseHeld; kept for the type
    let trackers: TrackerPass | null = null;
    // Renewed first, so the reads never run after another pass took over a lease this one let expire.
    if (shouldReadTrackers(status, shouldStop()) && (await takeLease(db, holder, clock(), SERVER_LEASE_MS))) {
      // A failure to list the clients counts as not read; the next pass tries again (as the local runner does).
      trackers = await readAllTrackers(db, deps.connectSheets, clock, shouldStop).catch((err: unknown) => {
        console.error("tracker reads failed", errorFields(err));
        return null;
      });
    }
    let sheets: SheetLookPass | null = null;
    // Before the alerts, which tell what it found. As the trackers: the lease is renewed first, and after a failure the next pass tries again.
    if (shouldReadTrackers(status, shouldStop()) && !trackers?.signInExpired && (await takeLease(db, holder, clock(), SERVER_LEASE_MS))) {
      sheets = await lookAtSheets(db, deps.connectSheets, { allowedEmails: deps.allowedEmails, clock, shouldStop }).catch((err: unknown) => {
        console.error("sheet looks failed", errorFields(err));
        return null;
      });
    }
    let alerts: AlertsOutcome | null = null;
    if (deps.alerts && !shouldStop()) {
      // As the trackers: the lease is renewed first. A failure never fails the pass; the next one tries again.
      try {
        if (await takeLease(db, holder, clock(), SERVER_LEASE_MS)) alerts = await deps.alerts(db, clock());
      } catch (err) {
        console.error("coach alerts failed", errorFields(err));
        // So the dashboard's notice and Settings show it; best effort, since the database may be what failed.
        const at = clock();
        await patchAlertsState(db, { lastError: { at: at.toISOString(), message: ALERTS_CHECK_FAILED } }, at).catch(() => {});
      }
    }
    return {
      ran: true,
      inbox: {
        state: status.state,
        imported: status.imported,
        waiting: status.waiting,
        stoppedEarly: status.stoppedEarly,
        notConnected: status.state === "signin_expired" && status.message === NOT_CONNECTED_MESSAGE,
      },
      trackers,
      sheets,
      alerts,
    };
  } finally {
    await releaseLease(db, holder);
  }
}

/** What "Check inbox now" says after a pass: a short fixed sentence with counts only. */
export function checkNowText(result: CoachPassResult): { ok: boolean; text: string } {
  if (!result.ran) return { ok: false, text: "A check is already running. Try again in a few minutes." };
  const { inbox } = result;
  if (inbox.state === "signin_expired") return { ok: false, text: inbox.notConnected ? NOT_CONNECTED_MESSAGE : new GoogleTokenExpired("db").message };
  if (inbox.state === "not_set_up") return { ok: false, text: "The Check-in inbox folders are not set up on this server yet." };
  if (inbox.state === "error") return { ok: false, text: "The inbox was checked but has a problem; the Check-in inbox notice says what." };
  const stopped = inbox.stoppedEarly ? " Stopped early; the next check continues." : "";
  return { ok: true, text: `Checked: ${inbox.imported} imported, ${inbox.waiting} waiting.${stopped}` };
}
