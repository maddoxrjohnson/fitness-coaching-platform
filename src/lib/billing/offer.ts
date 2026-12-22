import { and, eq, sql } from "drizzle-orm";
import { auditLog, checkouts, intakes } from "../../db/schema";
import { type Db, rowsOf } from "../../db/types";
import { hashIntakeToken, newIntakeToken } from "../intake/token";
import type { Pricing } from "../site/pricing";
import { type CreateSession, type ExpireSession, type PaidCheckoutInput, SESSION_MODE, chooseTerm, hasCents, offerSessionParams } from "./checkout";
import type { Billing } from "./checkout-text";

// "Offer a spot": the coach makes a pay link for a waitlist entry (offerSpot), the public /checkout/offer
// page shows it (readOffer), and its Pay button opens a Stripe session (payOffer); the webhook records the payment
// (src/lib/billing/events.ts). The link's token has the intake link's format (32 random bytes, base64url, only its
// SHA-256 stored, src/lib/intake/token.ts), in `checkouts.offer_token_hash`. Nothing is ever sent to the waitlister
// from here: the coach copies the link and sends it himself.

const GONE = "That waitlist entry no longer exists.";

/** Why a paying entry's link is not replaced, nor the entry deleted (deleteWaitlistEntry, ./waitlist). */
export const PAYING = "They are paying right now. Try again once that payment goes through or fails, or its Stripe page expires (within 24 hours).";

type OfferSpotResult = { ok: true; token: string } | { ok: false; message: string };

/**
 * Makes a pay link for one waitlist entry, for the coach: a fresh token whose hash replaces any earlier one (so an older
 * link stops working), offered now by the database's clock (as site_capacity and site_offer time it), with an audit row
 * holding the id only. Returns the token to show once. Only for an entry still on the waitlist with its intake in, and
 * not while it is paying (a session stored on it, from an earlier link): that session can still be paid, and is
 * recorded whatever link made it.
 */
export async function offerSpot(db: Db, checkoutId: string): Promise<OfferSpotResult> {
  return db.transaction(async (tx): Promise<OfferSpotResult> => {
    const [row] = await tx
      .select({ status: checkouts.status, sessionId: checkouts.stripeSessionId })
      .from(checkouts)
      .where(eq(checkouts.id, checkoutId))
      .for("update");
    if (row?.status === "pending" || (row?.status === "waitlist" && row.sessionId)) return { ok: false, message: PAYING };
    if (row?.status !== "waitlist") return { ok: false, message: GONE };
    const [intake] = await tx.select({ id: intakes.id }).from(intakes).where(eq(intakes.checkoutId, checkoutId));
    if (!intake) return { ok: false, message: GONE };
    const { token, hash } = newIntakeToken();
    await tx
      .update(checkouts)
      .set({ offerTokenHash: hash, offeredAt: sql`now()` })
      .where(and(eq(checkouts.id, checkoutId), eq(checkouts.status, "waitlist")));
    await tx.insert(auditLog).values({ action: "waitlist.offer", entity: "checkout", entityId: checkoutId, meta: null });
    return { ok: true, token };
  });
}

/**
 * What a pay link shows: `live`, the months to pay for (first name only); `paid`, a payment already made or settling
 * through it; `gone`, anything else (no such link, a replaced one, an offer over 14 days old), never saying which.
 */
export type OfferView = { state: "live" | "paid"; firstName: string; months: number } | { state: "gone" };

/** The pay link's view, through site_offer (drizzle/0033_offer_spot.sql); the site's role cannot read the offer columns. */
export async function readOffer(db: Db, token: unknown): Promise<OfferView> {
  const hash = hashIntakeToken(token);
  if (!hash) return { state: "gone" };
  const res = await db.execute(sql`select site_offer(${hash}) as v`);
  const v = rowsOf<{ v: { firstName: string; months: number; live: boolean; paid: boolean } | null }>(res)[0]?.v;
  if (!v || (!v.live && !v.paid)) return { state: "gone" };
  return { state: v.paid ? "paid" : "live", firstName: v.firstName, months: v.months };
}

/** The Stripe calls the Pay button makes; the real ones go to Stripe (offerStripe in ./stripe), tests pass fakes. */
export type OfferStripe = {
  create: CreateSession;
  /**
   * The session's status, payment page (Stripe gives the page only while it is open), mode and amount before any
   * promotion code, or null when Stripe has no such session.
   */
  retrieve(id: string): Promise<{ status: string | null; url: string | null; mode: string | null; amountCents: number | null; currency: string | null } | null>;
  /** Closes an open session (expireSession in ./stripe): one Stripe will not close is left as it is, without an error. */
  expire: ExpireSession;
};

/**
 * What the Pay button does: `url`, the Stripe page to send them to; else why not. `gone` and `paid` as OfferView;
 * `not_sold`, the term they joined for is no longer on offer (they message the coach);
 * `unavailable`, Stripe gave no page, or the prices are in a currency checkout refuses.
 */
type PayOfferResult = { ok: true; url: string } | { ok: false; reason: "gone" | "paid" | "not_sold" | "unavailable" };

/**
 * The Pay button on a pay link. In one transaction holding the entry's row lock (site_lock_offer), so two presses run
 * one after the other and never leave two payable sessions with only one recorded:
 * - a session already stored is asked of Stripe: complete, the payment is being recorded (the webhook has not run yet),
 *   so `paid`; open and charging just what was picked now (`billing`, at today's price), its page is reused (even past
 *   the offer's 14 days); open for the other way to pay or another price, it is closed first and Stripe asked again, so
 *   a client who goes back and picks the other way is never charged by the page they left; expired (or unknown to
 *   Stripe), a new one may replace it;
 * - the offer is checked again before a new session (still on the waitlist, under 14 days old);
 * - today's price is worked out from the saved prices (`pricing`), as chooseTerm does for the checkout form, for the
 *   months the entry joined for, and written with the new session through site_start_offer, which checks the offer
 *   once more. The capacity is not checked: the offer is the coach's decision that a spot is theirs.
 * Holding the lock over the Stripe calls keeps the transaction open for them (seconds; site_public's
 * idle_in_transaction_session_timeout is 30 s, scripts/site-role.sql). A Stripe failure throws and rolls back, leaving
 * the entry as it was; a session made but never stored that is paid anyway is a lost checkout for the coach, as for
 * startCheckout.
 */
export async function payOffer(db: Db, token: unknown, billing: Billing, pricing: Pricing, origin: string, stripe: OfferStripe, now: Date = new Date()): Promise<PayOfferResult> {
  const hash = hashIntakeToken(token);
  if (typeof token !== "string" || !hash) return { ok: false, reason: "gone" };
  return db.transaction(async (tx): Promise<PayOfferResult> => {
    const res = await tx.execute(sql`select site_lock_offer(${hash}) as v`);
    const lock = rowsOf<{ v: { id: string; status: string; live: boolean; session: string | null } | null }>(res)[0]?.v;
    if (!lock) return { ok: false, reason: "gone" };
    if (lock.status === "pending" || lock.status === "paid") return { ok: false, reason: "paid" };
    const [row] = await tx
      .select({ name: checkouts.name, email: checkouts.email, phone: checkouts.phone, timezone: checkouts.timezone, months: checkouts.months })
      .from(checkouts)
      .where(eq(checkouts.id, lock.id));
    const choice = row ? chooseTerm(pricing, row.months) : null;
    // A session already made is reused while it is open, even once the offer's 14 days have run out (a payer who started
    // on day 13 and came back from Stripe's page can still pay); one open without a page is refused rather than
    // replaced, so two payable sessions never exist.
    if (lock.session) {
      const existing = await stripe.retrieve(lock.session);
      if (existing?.status === "complete") return { ok: false, reason: "paid" };
      if (existing?.status === "open") {
        const same = existing.mode === SESSION_MODE[billing] && existing.amountCents === choice?.amountCents && existing.currency?.toUpperCase() === choice?.currency.toUpperCase();
        if (same) return existing.url ? { ok: true, url: existing.url } : { ok: false, reason: "unavailable" };
        if (!lock.live) return { ok: false, reason: "gone" };
        await stripe.expire(lock.session);
        // Asked again rather than assumed: it may have been paid in the meantime.
        const after = await stripe.retrieve(lock.session);
        if (after?.status === "complete") return { ok: false, reason: "paid" };
        if (after?.status === "open") return { ok: false, reason: "unavailable" };
      }
    }
    if (!lock.live) return { ok: false, reason: "gone" };
    if (!row || !choice) return { ok: false, reason: "not_sold" };
    if (!hasCents(choice.currency)) return { ok: false, reason: "unavailable" };
    const input: PaidCheckoutInput = { name: row.name, email: row.email, phone: row.phone, timezone: row.timezone, billing, ...choice };
    // Under the row lock nothing else makes a session for this entry, so the key only has to differ from an earlier
    // (expired) session's.
    const session = await stripe.create(offerSessionParams(lock.id, input, origin, token), { idempotencyKey: `offer-${lock.id}-${now.getTime()}` });
    if (!session.url) return { ok: false, reason: "unavailable" };
    const stored = await tx.execute(
      sql`select site_start_offer(${lock.id}::uuid, ${hash}, ${lock.session}, ${session.id}, ${choice.amountCents}, ${choice.currency}) as ok`,
    );
    if (rowsOf<{ ok: boolean }>(stored)[0]?.ok !== true) throw new Error("the offer changed while its session was made");
    return { ok: true, url: session.url };
  });
}
