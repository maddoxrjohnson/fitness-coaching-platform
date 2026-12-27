/**
 * The coach alerts' saved state in coach_settings (coach-only; the public site's role has no grant on it), key
 * `alerts`. Kept apart from the pass (run.ts) so the dashboard's notice and Settings can read it without loading it.
 * Holds times, counts and fixed messages only, never a name or address.
 */
import { eq, sql } from "drizzle-orm";
import { auditLog, coachSettings } from "../../db/schema";
import type { Db } from "../../db/types";

const ALERTS_KEY = "alerts";

/** What an inbox alert is about: Google needs reconnecting, a problem stopped the check, or exports are waiting. */
export type InboxAlertKind = "signin_expired" | "error" | "waiting";

export type AlertsState = {
  /** Off: new items are recorded as sent but not emailed, so turning alerts back on does not send a backlog. */
  enabled: boolean;
  /**
   * ISO time alerts were turned off, until the pass has emailed that they are (so someone else turning them off, with a
   * copied session, is noticed); null once it has, and while they are on.
   */
  offToTell: string | null;
  /** ISO time of the first run, which records what is already true without sending; null before it. */
  baselinedAt: string | null;
  /** ISO time of the newest payment audit row seen; the next run looks back from an hour before it. */
  auditCursor: string | null;
  /**
   * Each inbox problem going on now, by kind, with the ISO time of the pass that first saw it, so one problem alerts
   * once even when another kind comes and goes in between.
   */
  inboxEpisodes: InboxEpisodes;
  lastSentAt: string | null;
  lastSentCount: number;
  /** The last failure, with a fixed or redacted message; cleared by a later send, a test send or turning alerts on. */
  lastError: { at: string; message: string } | null;
};

export type InboxEpisodes = Partial<Record<InboxAlertKind, string>>;

const INBOX_KINDS: readonly InboxAlertKind[] = ["signin_expired", "error", "waiting"];

const isoOrNull = (v: unknown): string | null => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? v : null);

/** Reads a saved value defensively: anything missing or malformed takes its default (alerts on, nothing sent yet). */
function parseAlertsState(value: unknown): AlertsState {
  const v = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  const episodes: InboxEpisodes = {};
  const map = typeof v.inboxEpisodes === "object" && v.inboxEpisodes !== null ? (v.inboxEpisodes as Record<string, unknown>) : {};
  for (const k of INBOX_KINDS) {
    const since = isoOrNull(map[k]);
    if (since) episodes[k] = since;
  }
  const err = typeof v.lastError === "object" && v.lastError !== null ? (v.lastError as Record<string, unknown>) : null;
  const count = v.lastSentCount;
  return {
    enabled: v.enabled !== false,
    offToTell: isoOrNull(v.offToTell),
    baselinedAt: isoOrNull(v.baselinedAt),
    auditCursor: isoOrNull(v.auditCursor),
    inboxEpisodes: episodes,
    lastSentAt: isoOrNull(v.lastSentAt),
    lastSentCount: typeof count === "number" && Number.isInteger(count) && count >= 0 ? count : 0,
    lastError: err && isoOrNull(err.at) && typeof err.message === "string" ? { at: err.at as string, message: err.message.slice(0, 300) } : null,
  };
}

export async function getAlertsState(db: Db): Promise<AlertsState> {
  const [row] = await db.select({ value: coachSettings.value }).from(coachSettings).where(eq(coachSettings.key, ALERTS_KEY));
  return parseAlertsState(row?.value);
}

/**
 * Merges `patch` into the saved state in one statement. The pass and the Settings switch each write only their own
 * fields, so a pass running while the coach turns alerts off never puts the old setting back.
 */
export async function patchAlertsState(db: Db, patch: Partial<AlertsState>, now: Date): Promise<void> {
  const value = JSON.parse(JSON.stringify(patch)) as Record<string, unknown>;
  await db
    .insert(coachSettings)
    .values({ key: ALERTS_KEY, value, updatedAt: now })
    .onConflictDoUpdate({
      target: coachSettings.key,
      // A saved value that is not an object is replaced rather than merged.
      set: { value: sql`(case when jsonb_typeof(${coachSettings.value}) = 'object' then ${coachSettings.value} else '{}'::jsonb end) || excluded.value`, updatedAt: now },
    });
}

/**
 * Turns alerts on or off, with an audit row. Turning them on from off drops an old failure, so its notice does not come
 * back; saving with alerts already on keeps a current one. Turning them off from on leaves the pass one last email to
 * send, saying so.
 */
export async function setAlertsEnabled(db: Db, enabled: boolean, now: Date): Promise<void> {
  await db.transaction(async (tx) => {
    const wasOn = (await getAlertsState(tx)).enabled;
    const change: Partial<AlertsState> = enabled === wasOn ? {} : enabled ? { lastError: null, offToTell: null } : { offToTell: now.toISOString() };
    await patchAlertsState(tx, { enabled, ...change }, now);
    await tx.insert(auditLog).values({ at: now, action: "settings.alerts", entity: "site", meta: { enabled } });
  });
}

/** The "Alerts could not be sent" notice's message, or null: alerts are on and the last send failed after the last success. */
export function alertsFailure(state: AlertsState): string | null {
  if (!state.enabled || !state.lastError) return null;
  if (state.lastSentAt && Date.parse(state.lastSentAt) >= Date.parse(state.lastError.at)) return null;
  return state.lastError.message;
}
