import { and, count, eq, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { auditLog, checkouts } from "../../db/schema";
import { type Db, rowsOf } from "../../db/types";

// Checkouts that were never paid: how long each is kept, their purge, and deleting one.

/** Open checkouts older than this are deleted; a Checkout Session expires after 24 hours at most. */
export const OPEN_CHECKOUT_TTL_MS = 48 * 60 * 60 * 1000;

/**
 * Pending checkouts (completed, payment still settling) older than this are deleted. Stripe always reports a delayed
 * payment as succeeded or failed, well within this; the purge only catches a report that was lost.
 */
export const PENDING_CHECKOUT_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** The purge's cut-offs as of `now`: open checkouts made before `open`, pending ones made before `pending`. */
const unpaidCutoffs = (now: Date) => ({ open: new Date(now.getTime() - OPEN_CHECKOUT_TTL_MS), pending: new Date(now.getTime() - PENDING_CHECKOUT_TTL_MS) });

/**
 * What the purge handles as of `now`: open checkouts older than 48 hours and pending ones older than 30 days (deleted,
 * as site_purge_checkouts does), and waitlist entries paying through an offer whose result never came (released, as
 * site_release_stale_offers does): one with an offer session made over 48 hours ago, or pending 30 days after its
 * session was made. Every cut-off is clamped to the database's clock as well, as in both functions.
 */
const unpaidCheckouts = (now: Date) => {
  const cut = unpaidCutoffs(now);
  const openBefore = sql`least(${cut.open.toISOString()}::timestamptz, now() - interval '48 hours')`;
  const pendingBefore = sql`least(${cut.pending.toISOString()}::timestamptz, now() - interval '30 days')`;
  const sessionAt = sql`coalesce(${checkouts.sessionStartedAt}, '-infinity'::timestamptz)`;
  return or(
    and(isNull(checkouts.waitlistedAt), or(and(eq(checkouts.status, "open"), lt(checkouts.createdAt, openBefore)), and(eq(checkouts.status, "pending"), lt(checkouts.createdAt, pendingBefore)))),
    and(
      isNotNull(checkouts.waitlistedAt),
      eq(checkouts.status, "waitlist"),
      isNotNull(checkouts.stripeSessionId),
      sql`${sessionAt} < ${openBefore}`,
    ),
    and(
      isNotNull(checkouts.waitlistedAt),
      eq(checkouts.status, "pending"),
      sql`coalesce(${checkouts.sessionStartedAt}, ${checkouts.createdAt}) < ${pendingBefore}`,
    ),
  );
};

/** How many checkouts `purgeUnpaidCheckouts` would delete or release now (for a dry run). */
export async function countUnpaidCheckouts(db: Db, now: Date): Promise<number> {
  const [r] = await db.select({ n: count() }).from(checkouts).where(unpaidCheckouts(now));
  return r.n;
}

/**
 * Deletes open checkouts older than 48 hours, those whose expiry event was lost, and pending ones older than 30 days,
 * those whose payment result was lost, so details typed for a payment never made are not kept. A waitlist entry paying
 * through an offer is never deleted here: one whose result was lost the same way (an offer session over 48 hours old
 * still stored, or pending 30 days after its session was made) goes back on the waitlist with its offer, its session
 * cleared, so it is no longer held as paying and its intake is kept (the waitlist purge, ./waitlist, bounds it from
 * then on), with one `waitlist.release` audit row holding the two counts. Returns how many it deleted or released.
 * Runs at each checkout start, from the daily cron (`/api/cron/purge`) and from `scripts/purge.ts`.
 */
export async function purgeUnpaidCheckouts(db: Db, now: Date): Promise<number> {
  // Through site_purge_checkouts (drizzle/0036_purge_clamp.sql) and
  // site_release_stale_offers (0033): the hosted site's role holds no DELETE on checkouts, so it can never delete a
  // paid one (and its intake) itself, nor move a waitlist entry.
  const cut = unpaidCutoffs(now);
  const open = cut.open.toISOString();
  const pending = cut.pending.toISOString();
  return db.transaction(async (tx) => {
    const released = rowsOf<{ v: { sessions: number; pending: number } }>(
      await tx.execute(sql`select site_release_stale_offers(${open}::timestamptz, ${pending}::timestamptz) as v`),
    )[0].v;
    if (released.sessions > 0 || released.pending > 0) {
      await tx.insert(auditLog).values({ action: "waitlist.release", entity: "checkout", entityId: null, meta: { sessions: released.sessions, pending: released.pending } });
    }
    const res = await tx.execute(sql`select site_purge_checkouts(${open}::timestamptz, ${pending}::timestamptz) as n`);
    return rowsOf<{ n: number }>(res)[0].n + released.sessions + released.pending;
  });
}

/**
 * Deletes one checkout when its status is one of `statuses` (open or pending; a paid checkout, and a row that started
 * on the waitlist, are never deleted here),
 * through site_delete_checkout (drizzle/0029_site_checkout_guard.sql), as the hosted site's role holds no DELETE on
 * checkouts. Returns whether it deleted it.
 */
export async function deleteUnpaidCheckout(db: Db, id: string, statuses: readonly ("open" | "pending")[]): Promise<boolean> {
  const list = sql.join(
    statuses.map((s) => sql`${s}`),
    sql`, `,
  );
  const res = await db.execute(sql`select site_delete_checkout(${id}::uuid, array[${list}]::text[]) as ok`);
  return rowsOf<{ ok: boolean }>(res)[0].ok;
}
