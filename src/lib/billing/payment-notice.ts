import { and, count, eq, gt, sql } from "drizzle-orm";
import { payments, siteSettings } from "../../db/schema";
import type { Db } from "../../db/types";

const KEY = "pipeline_seen_at";

/** The latest payment (by when it was recorded) the coach has seen on the Pipeline page, or null if never. */
async function pipelineSeenAt(db: Db): Promise<Date | null> {
  const [row] = await db.select({ value: siteSettings.value }).from(siteSettings).where(eq(siteSettings.key, KEY));
  const at = typeof row?.value === "string" ? new Date(row.value) : null;
  return at && !Number.isNaN(at.getTime()) ? at : null;
}

/**
 * Sign-up payments (recorded by a checkout) after the latest one the coach has seen on the Pipeline page (all of them
 * if never). Renewals are left out: they show on the client's Billing panel, not as news.
 */
export async function countNewPayments(db: Db): Promise<number> {
  const seen = await pipelineSeenAt(db);
  const signUp = eq(payments.source, "checkout");
  const [row] = await db.select({ n: count() }).from(payments).where(seen ? and(signUp, gt(payments.recordedAt, seen)) : signUp);
  return row?.n ?? 0;
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

/**
 * Records that the coach has seen payments up to `given` (the latest recorded-at the Pipeline page showed, as ISO).
 * The value comes from the browser, so it is checked and clamped to no later than now. The mark only moves forward: a
 * stale tab sending an older time changes nothing. Returns false when `given` is not a valid time or the mark is
 * already at or past it.
 */
export async function markPipelineSeen(db: Db, given: unknown, now: Date = new Date()): Promise<boolean> {
  if (typeof given !== "string" || !ISO.test(given)) return false;
  const at = new Date(given);
  if (Number.isNaN(at.getTime())) return false;
  const value = (at > now ? now : at).toISOString();
  // One statement, so two tabs at once still keep the later mark. Every value under this key is written here as ISO.
  // Returns whether the mark moved, so the caller refreshes the layout only then.
  const before = await db.select({ value: siteSettings.value }).from(siteSettings).where(eq(siteSettings.key, KEY));
  const prev = typeof before[0]?.value === "string" ? new Date(before[0].value) : null;
  if (prev && !Number.isNaN(prev.getTime()) && prev.getTime() >= new Date(value).getTime()) return false;
  await db
    .insert(siteSettings)
    .values({ key: KEY, value })
    .onConflictDoUpdate({
      target: siteSettings.key,
      set: {
        value: sql`case when (${siteSettings.value} #>> '{}')::timestamptz >= ${value}::timestamptz then ${siteSettings.value} else excluded.value end`,
        updatedAt: now,
      },
    });
  return true;
}
