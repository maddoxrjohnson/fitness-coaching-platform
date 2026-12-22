/**
 * One coach alerts pass, at the end of the server's check-in pass (coach-pass.ts): anything new goes to the coaching
 * Gmail in one email, and each item's key is recorded only after the send succeeded, so a failed send is tried again
 * next pass (a repeat is better than a loss). The first run, and every run while alerts are off, records what is there
 * without sending. Returns counts only.
 */
import { and, like, lt, notInArray, or, sql } from "drizzle-orm";
import { checkouts, clients, coachAlertsSent, questions } from "../../db/schema";
import type { Db } from "../../db/types";
import { getImportSettings } from "../checkins/import-settings";
import { collectAlerts } from "./collect";
import { ALERTS_CHECK_FAILED, type AlertSend, alertEmail, alertErrorText } from "./send";
import { type AlertsState, getAlertsState, patchAlertsState } from "./state";

/**
 * Check-in, payment, term-ending and sign-in keys are kept this long (their items are never looked at again by then; see
 * AUDIT_LOOKBACK_MS). Intake keys are few and kept, so an intake left unread never alerts twice, and so are wrong-code
 * keys (one per episode). Inbox keys are pruned at the same age unless their problem is still going, so a long inbox
 * problem never alerts twice either. Retention keys are kept while their client's row exists, so a client still due is
 * never alerted twice however long they wait; once the client is deleted their keys go. Question keys are kept while
 * their question exists, so one left unanswered never alerts twice; once it is deleted (by hand or by the 12-month
 * purge) its key goes. Waitlist keys likewise, while their checkout exists.
 */
const SENT_KEEP_MS = 180 * 86_400_000;

export type AlertsOutcome = { outcome: "sent" | "baseline" | "nothing" | "off" | "failed"; items: number };

type AlertsDeps = {
  db: Db;
  now: Date;
  send: AlertSend;
  /** The coach app's origin for the links (`coachOrigin()`). */
  origin: string;
};

const later = (a: string | null, b: Date | null): string | null => {
  if (!b) return a;
  return a && Date.parse(a) >= b.getTime() ? a : b.toISOString();
};

/** Never throws for a send failure (it is saved as `lastError`); a database error does throw. */
export async function runAlerts(deps: AlertsDeps): Promise<AlertsOutcome> {
  const { db, now } = deps;
  const state = await getAlertsState(db);
  const { items, maxAuditAt, inboxEpisodes } = await collectAlerts(db, now, state);
  const record = async (tx: Db, patch: Partial<AlertsState>) => {
    if (items.length > 0) await tx.insert(coachAlertsSent).values(items.map((i) => ({ key: i.key, sentAt: now }))).onConflictDoNothing();
    await patchAlertsState(tx, patch, now);
  };

  // A failure of the check itself (coach-pass.ts) is disproved by any run that completes; a send failure stays until a
  // send works.
  const checkOk: Partial<AlertsState> = state.lastError?.message === ALERTS_CHECK_FAILED ? { lastError: null } : {};

  let result: AlertsOutcome;
  if (state.baselinedAt === null || !state.enabled) {
    // Recorded as if sent: the first run's history, or what came in while alerts were off.
    const first = state.baselinedAt === null;
    await db.transaction((tx) =>
      record(tx, {
        ...checkOk,
        inboxEpisodes,
        auditCursor: later(first ? later(state.auditCursor, now) : state.auditCursor, maxAuditAt),
        baselinedAt: state.baselinedAt ?? now.toISOString(),
      }),
    );
    result = { outcome: first ? "baseline" : "off", items: items.length };
  } else if (items.length === 0) {
    await patchAlertsState(db, { ...checkOk, inboxEpisodes, auditCursor: later(state.auditCursor, maxAuditAt) }, now);
    result = { outcome: "nothing", items: 0 };
  } else {
    const timeZone = (await getImportSettings(db).catch(() => null))?.phoneTimeZone ?? "UTC";
    let failed: string | null = null;
    try {
      await deps.send(alertEmail(items, deps.origin, timeZone));
    } catch (e) {
      failed = alertErrorText(e);
    }
    if (failed !== null) {
      // No key and no cursor move, so every item is tried again. The inbox episodes are kept so their keys stay the same.
      await patchAlertsState(db, { inboxEpisodes, lastError: { at: now.toISOString(), message: failed } }, now);
      return { outcome: "failed", items: items.length };
    }
    await db.transaction((tx) =>
      record(tx, { inboxEpisodes, auditCursor: later(state.auditCursor, maxAuditAt), lastSentAt: now.toISOString(), lastSentCount: items.length, lastError: null }),
    );
    result = { outcome: "sent", items: items.length };
  }
  const current = Object.entries(inboxEpisodes).map(([kind, since]) => `inbox:${kind}:${since}`);
  const inboxOld = current.length > 0 ? and(like(coachAlertsSent.key, "inbox:%"), notInArray(coachAlertsSent.key, current)) : like(coachAlertsSent.key, "inbox:%");
  await db
    .delete(coachAlertsSent)
    .where(and(lt(coachAlertsSent.sentAt, new Date(now.getTime() - SENT_KEEP_MS)), or(like(coachAlertsSent.key, "checkin:%"), like(coachAlertsSent.key, "audit:%"), like(coachAlertsSent.key, "ending:%"), inboxOld)));
  await db
    .delete(coachAlertsSent)
    .where(and(like(coachAlertsSent.key, "retention:%"), sql`not exists (select 1 from ${clients} where ${clients.id}::text = split_part(${coachAlertsSent.key}, ':', 2))`));
  await db
    .delete(coachAlertsSent)
    .where(and(like(coachAlertsSent.key, "question:%"), sql`not exists (select 1 from ${questions} where ${questions.id}::text = split_part(${coachAlertsSent.key}, ':', 2))`));
  await db
    .delete(coachAlertsSent)
    .where(and(like(coachAlertsSent.key, "waitlist:%"), sql`not exists (select 1 from ${checkouts} where ${checkouts.id}::text = split_part(${coachAlertsSent.key}, ':', 2))`));
  return result;
}
