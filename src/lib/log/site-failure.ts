/**
 * Tells the coach when something a visitor or Stripe needs, or a daily purge, fails on the public site: one `site.failed`
 * audit row, which the coach alerts email within a pass (src/lib/alerts/collect.ts). At most one row per kind in each
 * REPEAT_MS window (fixed, from 00:00 UTC), however many visitors hit it, so a flood cannot fill the audit log or the
 * coach's mail. The window is claimed with a stripe_events row (the site role may insert and read those, and insert
 * audit rows; it can read no audit row), as a lost checkout's is (src/lib/billing/events.ts). A failure of the database
 * itself cannot be recorded here; it is in the logs only.
 */
import { after } from "next/server";
import { getDb } from "../../db/client";
import { auditLog, stripeEvents } from "../../db/schema";
import type { Db } from "../../db/types";
import { errorFields } from "./error-fields";

/**
 * What failed: starting a checkout, paying for an offered spot, sending a question or an intake, a Stripe event, moving a
 * plan's renewal to follow the start date the coach entered (src/lib/billing/move-renewal.ts), or one of the daily purges
 * (src/lib/cron-purge.ts).
 */
export type SiteFailure =
  | "checkout"
  | "offer"
  | "question"
  | "intake"
  | "webhook"
  | "renewal_date"
  | "purge_checkouts"
  | "purge_applications"
  | "purge_questions"
  | "purge_waitlist";

const REPEAT_MS = 6 * 3_600_000;

/** A short fixed code (an SQLSTATE, or Stripe's own, such as `api_key_expired`); anything else is left out. */
const CODE = /^[A-Za-z0-9_]{1,60}$/;

/** What errorFields says, with Stripe's lower-case code too, which it leaves out. Never a message. */
export function siteErrorFields(err: unknown): { error: string; code?: string } {
  const fields = errorFields(err);
  const code = (err as { code?: unknown } | null | undefined)?.code;
  return typeof code === "string" && CODE.test(code) ? { ...fields, code } : fields;
}

/** Writes the row for this window unless there is one; true when it wrote it. */
export async function recordSiteFailure(db: Db, what: SiteFailure, err: unknown, now: Date = new Date()): Promise<boolean> {
  const window = new Date(Math.floor(now.getTime() / REPEAT_MS) * REPEAT_MS).toISOString();
  return db.transaction(async (tx) => {
    // Never a Stripe event id, which starts "evt_".
    const first = await tx.insert(stripeEvents).values({ id: `site.failed:${what}:${window}` }).onConflictDoNothing().returning({ id: stripeEvents.id });
    if (first.length === 0) return false;
    await tx.insert(auditLog).values({ at: now, action: "site.failed", entity: "site", meta: { what, ...siteErrorFields(err) } });
    return true;
  });
}

/**
 * recordSiteFailure once the response has gone, so the visitor (or Stripe) never waits for it. It never throws: a failure
 * to record must not change the answer.
 */
export function reportSiteFailure(what: SiteFailure, err: unknown): void {
  const lost = (e: unknown) => console.error("site failure not recorded", { what, ...errorFields(e) });
  try {
    after(async () => {
      try {
        await recordSiteFailure(await getDb(), what, err);
      } catch (e) {
        lost(e);
      }
    });
  } catch (e) {
    lost(e);
  }
}

/** For a refusal that is our own setup's fault (a missing key, address or price), which throws nothing. */
export class NotConfiguredError extends Error {
  override name = "NotConfiguredError";
}

/** No page to send the visitor to: Stripe gave none, or (an offer) the saved currency cannot be charged. */
export class NoPaymentPageError extends Error {
  override name = "NoPaymentPageError";
}
