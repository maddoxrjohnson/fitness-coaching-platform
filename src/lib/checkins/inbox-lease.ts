/**
 * The lease that lets one check-in pass run at a time, a row in site_settings. The inbox pass (`drive-inbox.ts`) runs
 * under it, and on the server so does the rest of the pass (`coach-pass.ts`).
 */
import { and, eq, sql } from "drizzle-orm";
import { siteSettings } from "../../db/schema";
import type { Db } from "../../db/types";

const LOCK_KEY = "checkin_inbox_lock";

/** The local runner's lease: long, as a pass there has no time limit. */
export const LEASE_MS = 30 * 60_000;
/**
 * The server's lease: just over the longest function (800 s), so every renewal covers the rest of the pass and no
 * second pass can start under it. Renewed between zips and before the tracker reads, so a pass killed at its limit
 * after a late renewal leaves the lease up to about 13 minutes past its end: the next 15-minute run may answer busy
 * (one run skipped, nothing lost), and "Check inbox now" says "already running" until it expires.
 */
export const SERVER_LEASE_MS = 14 * 60_000;

/** Takes (or renews) the one-pass-at-a-time lease; false when another pass holds an unexpired one. */
export async function takeLease(db: Db, holder: string, now: Date, leaseMs: number = LEASE_MS): Promise<boolean> {
  const value = { holder, until: new Date(now.getTime() + leaseMs).toISOString() };
  const rows = await db
    .insert(siteSettings)
    .values({ key: LOCK_KEY, value })
    .onConflictDoUpdate({
      target: siteSettings.key,
      set: { value, updatedAt: new Date() },
      setWhere: sql`coalesce((${siteSettings.value}->>'until')::timestamptz, '-infinity'::timestamptz) < ${now.toISOString()}::timestamptz or ${siteSettings.value}->>'holder' = ${holder}`,
    })
    .returning({ key: siteSettings.key });
  return rows.length === 1;
}

export async function releaseLease(db: Db, holder: string): Promise<void> {
  // A failed release (database gone) must not hide the pass's own error; the lease then just expires.
  await db.delete(siteSettings).where(and(eq(siteSettings.key, LOCK_KEY), sql`${siteSettings.value}->>'holder' = ${holder}`)).catch(() => undefined);
}
