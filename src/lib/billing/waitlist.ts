import { and, asc, count, desc, eq, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { auditLog, checkouts, intakes } from "../../db/schema";
import { type Db, rowsOf } from "../../db/types";
import { lockEmail } from "../applications/convert";
import { isDemo } from "../demo";
import { type CheckoutIntake, getIntakesByCheckouts } from "../intake/panel";
import { newIntakeToken } from "../intake/token";
import { confirmsDelete, isDeleteWord } from "../people/confirm-name";
import { RETENTION_MONTHS, monthsBefore } from "../people/purge";
import { OFFER_TTL_MS } from "../site/capacity";
import type { CheckoutInput } from "./checkout";
import { PAYING } from "./offer";

/**
 * A waitlist entry whose intake has not come this long after it joined is deleted. 24 hours, so with the purge running
 * once a day an unfinished entry is gone within the 2 days the privacy policy says.
 */
export const WAITLIST_UNSTARTED_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Whether this email belongs to a client already counted as taking a spot (paid, plan in progress or active), compared
 * without case. Such a client may still pay while the spots are full (an upfront client buying their next block), as
 * the checkout action allows. The trade-off: someone trying emails could tell a current client's from where the form
 * sends them (Stripe rather than the waitlist). The other way would be a pay link from the client's billing panel.
 */
export async function isCountedClient(db: Db, email: string): Promise<boolean> {
  const res = await db.execute(
    sql`select exists (select 1 from clients where status in ('paid', 'plan_in_progress', 'active') and lower(email) = lower(${email})) as yes`,
  );
  return rowsOf<{ yes: boolean }>(res)[0]?.yes === true;
}

/**
 * The most entries queued on the waitlist at once, with or without their intake. Spots open one at a time, so a real
 * queue never comes near it; it stops a script that gets past the bot check from adding entries without end, each of
 * which (once its intake is in) keeps the site full and is one more for the coach to delete.
 */
export const WAITLIST_MAX = 50;

/**
 * The advisory lock every waitlist join takes, so joins run one at a time and a burst cannot pass the cap together. The
 * two-number form has its own key space, apart from lockEmail's one-number hashtext keys, so it never meets an email's
 * lock; 777 marks this app's locks, 1 the waitlist join.
 */
const JOIN_LOCK = sql`select pg_advisory_xact_lock(777, 1)`;

export type JoinResult = { ok: true; token: string } | { ok: false; already: true } | { ok: false; full: true };

/**
 * Saves a waitlist entry while the spots are full: the checkout form's details, the plan and today's price, and its
 * intake link's token hash, with no Stripe session; the payer is asked for the intake. Returns the link's token. Plain
 * SQL naming only these columns, as startCheckout does (scripts/site-role.sql); the waitlist time is the database's
 * (its trigger sets it for the hosted site's role whatever is passed).
 *
 * One entry per email (compared without case), under the per-email lock: when that email already has an entry with its
 * intake in (on the waitlist, or paying through an offer with a bank payment settling), nothing is saved and `already`
 * is returned (the form then says they are on the waitlist; someone trying
 * emails could learn that one is queued, which tells them less than the current-client check already does). An earlier
 * entry with no intake and no offer (someone who went back and sent the form again) is deleted first, through
 * site_drop_unstarted_waitlist (drizzle/0032_waitlist.sql), as the hosted site's role holds no DELETE on checkouts.
 *
 * With WAITLIST_MAX entries already queued, nothing is saved and `full` is returned. Joins take one shared lock
 * (JOIN_LOCK) so that a burst of them cannot pass the cap together.
 */
export async function joinWaitlist(db: Db, input: CheckoutInput): Promise<JoinResult> {
  return db.transaction(async (tx): Promise<JoinResult> => {
    await lockEmail(tx, input.email);
    const res = await tx.execute(sql`
      select exists (
        select 1 from checkouts c
        where (c.status = 'waitlist' or (c.status = 'pending' and c.waitlisted_at is not null)) and lower(c.email) = lower(${input.email})
          and exists (select 1 from intakes i where i.checkout_id = c.id)
      ) as yes`);
    if (rowsOf<{ yes: boolean }>(res)[0]?.yes === true) return { ok: false, already: true };
    // Taken after the email's lock, always in that order, so joins under different emails wait for each other here and
    // each counts the ones before it (each statement reads what has committed by then). Held until the transaction ends.
    await tx.execute(JOIN_LOCK);
    // Every queued entry, with its intake or not, but this email's own without one and without a Stripe session, which
    // the drop below replaces anyway. The drop also needs no offer (offered_at null), which this role cannot read; an
    // entry without its intake is never offered (offerSpot needs the intake), so leaving that out changes nothing.
    const queued = await tx.execute(sql`
      select count(*)::int as n from checkouts c
      where c.status = 'waitlist' and c.waitlisted_at is not null
        and not (lower(c.email) = lower(${input.email}) and c.stripe_session_id is null
          and not exists (select 1 from intakes i where i.checkout_id = c.id))`);
    if ((rowsOf<{ n: number }>(queued)[0]?.n ?? 0) >= WAITLIST_MAX) return { ok: false, full: true };
    await tx.execute(sql`select site_drop_unstarted_waitlist(${input.email})`);
    const intake = newIntakeToken();
    await tx.execute(sql`
      insert into checkouts (name, email, phone, timezone, plan, months, amount_cents, currency, intake_token_hash, status, waitlisted_at, intake_needed)
      values (${input.name}, ${input.email}, ${input.phone}, ${input.timezone}, ${input.plan}, ${input.months}, ${input.amountCents}, ${input.currency}, ${intake.hash}, 'waitlist', now(), true)`);
    return { ok: true, token: intake.token };
  });
}

/** The purge's cut-offs as of `now`: entries without an intake joined before `unstarted`, any joined before `old`. */
const waitlistCutoffs = (now: Date) => ({ unstarted: new Date(now.getTime() - WAITLIST_UNSTARTED_TTL_MS), old: monthsBefore(now, RETENTION_MONTHS) });

const hasIntake = sql`exists (select 1 from ${intakes} where ${intakes.checkoutId} = ${checkouts.id})`;

/** How many waitlist entries `purgeWaitlist` would delete now (for a dry run): never one with a live offer or paying. */
export async function countWaitlistPurge(db: Db, now: Date): Promise<number> {
  const cut = waitlistCutoffs(now);
  const [r] = await db
    .select({ n: count() })
    .from(checkouts)
    .where(
      and(
        eq(checkouts.status, "waitlist"),
        isNull(checkouts.stripeSessionId),
        sql`(${checkouts.offeredAt} is null or ${checkouts.offeredAt} <= now() - interval '14 days')`,
        or(and(lt(checkouts.waitlistedAt, cut.unstarted), sql`not ${hasIntake}`), lt(checkouts.waitlistedAt, cut.old)),
      ),
    );
  return r.n;
}

/**
 * Deletes waitlist entries whose intake never came within 24 hours, and any still on the waitlist 12 calendar months
 * after joining, with their intakes, as the privacy policy promises, but never one with a live offer or paying through
 * one (drizzle/0033_offer_spot.sql); with one `waitlist.purge` audit row holding the
 * count only (none when nothing was deleted). Returns the count. Through site_purge_waitlist
 * (drizzle/0032_waitlist.sql): the hosted site's role holds no DELETE on checkouts.
 *
 * Runs when the Questions page loads (`purgeWaitlistOnLoad`), from the daily cron (`/api/cron/purge`) and from
 * `scripts/purge.ts`.
 */
export async function purgeWaitlist(db: Db, now: Date): Promise<number> {
  const cut = waitlistCutoffs(now);
  return db.transaction(async (tx) => {
    const res = await tx.execute(sql`select site_purge_waitlist(${cut.unstarted.toISOString()}::timestamptz, ${cut.old.toISOString()}::timestamptz) as n`);
    const n = rowsOf<{ n: number }>(res)[0].n;
    if (n > 0) await tx.insert(auditLog).values({ action: "waitlist.purge", entity: "checkout", entityId: null, meta: { count: n } });
    return n;
  });
}

/** The purge the Questions page runs as it loads, as purgeOnQuestionsLoad. Returns the count, or null when it did not run or failed. */
export async function purgeWaitlistOnLoad(db: Db, now: Date): Promise<number | null> {
  if (isDemo()) return null;
  try {
    return await purgeWaitlist(db, now);
  } catch (err) {
    console.error("waitlist purge failed", { error: err instanceof Error ? err.name : "unknown" });
    return null;
  }
}

/** The entries listWaitlist shows: on the waitlist, or paying through an offer. */
const listed = () => and(isNotNull(checkouts.waitlistedAt), inArray(checkouts.status, ["waitlist", "pending"]));

export type WaitlistEntry = {
  id: string;
  name: string;
  email: string;
  phone: string;
  plan: "monthly" | "upfront";
  months: number;
  waitlistedAt: Date;
  /**
   * waiting: never offered; offered: an offer under 14 days old (until `offerEnds`); expired: an older offer; paying: a
   * payment through the offer is in progress (Stripe's page made, or a bank payment settling). Once paid, the entry is
   * a client and leaves the list.
   */
  state: "waiting" | "offered" | "expired" | "paying";
  offerEnds: Date | null;
  intake: CheckoutIntake;
};

/**
 * Waitlist entries with their intake in, in the order they joined (the queue), and those paying through an offer
 * (pending, a bank payment settling, which is no longer status 'waitlist'). The coach's role reads everything.
 */
export async function listWaitlist(db: Db, now: Date): Promise<WaitlistEntry[]> {
  const rows = await db
    .select({
      id: checkouts.id,
      name: checkouts.name,
      email: checkouts.email,
      phone: checkouts.phone,
      plan: checkouts.plan,
      months: checkouts.months,
      waitlistedAt: checkouts.waitlistedAt,
      offeredAt: checkouts.offeredAt,
      status: checkouts.status,
      sessionId: checkouts.stripeSessionId,
    })
    .from(checkouts)
    .where(and(listed(), hasIntake))
    .orderBy(asc(checkouts.waitlistedAt), asc(checkouts.id));
  // The intakes in one query rather than one per entry, so a long list does not slow the page.
  const intakesFor = await getIntakesByCheckouts(db, rows.map((r) => r.id), now);
  const out: WaitlistEntry[] = [];
  for (const r of rows) {
    const intake = intakesFor.get(r.id);
    if (!intake || !r.waitlistedAt) continue;
    const offerEnds = r.offeredAt ? new Date(r.offeredAt.getTime() + OFFER_TTL_MS) : null;
    const state = r.status === "pending" || r.sessionId ? "paying" : !offerEnds ? "waiting" : offerEnds > now ? "offered" : "expired";
    out.push({ id: r.id, name: r.name, email: r.email, phone: r.phone, plan: r.plan, months: r.months, waitlistedAt: r.waitlistedAt, state, offerEnds, intake });
  }
  return out;
}

export type UnfinishedEntry = Pick<WaitlistEntry, "id" | "name" | "email" | "phone" | "plan" | "months" | "waitlistedAt">;

/**
 * People who sent the form while the spots were full but not the intake after it, the newest first. They hold no place
 * in the queue (site_capacity and capacityStatus count only entries with an intake) and cannot be offered a spot; the
 * purge deletes them 24 hours after they joined, so the coach sees them here while there is time to write to them.
 * Someone who has paid since, when a spot opened, is left out (a client taking a spot, as isCountedClient counts them,
 * or a bank payment settling): their unfinished row stays until the purge, but there is nothing left to finish.
 */
export async function listUnfinished(db: Db): Promise<UnfinishedEntry[]> {
  const rows = await db
    .select({
      id: checkouts.id,
      name: checkouts.name,
      email: checkouts.email,
      phone: checkouts.phone,
      plan: checkouts.plan,
      months: checkouts.months,
      waitlistedAt: checkouts.waitlistedAt,
    })
    .from(checkouts)
    .where(
      and(
        eq(checkouts.status, "waitlist"),
        isNotNull(checkouts.waitlistedAt),
        // Never one with a Stripe session (one without its intake cannot be offered, so none has), so every entry listed
        // is one deleteWaitlistEntries deletes.
        isNull(checkouts.stripeSessionId),
        sql`not ${hasIntake}`,
        sql`not exists (select 1 from clients c where c.status in ('paid', 'plan_in_progress', 'active') and lower(c.email) = lower(${checkouts.email}))`,
        sql`not exists (select 1 from checkouts p where p.status = 'pending' and lower(p.email) = lower(${checkouts.email}))`,
      ),
    )
    .orderBy(desc(checkouts.waitlistedAt), asc(checkouts.id));
  return rows.flatMap((r) => (r.waitlistedAt ? [{ ...r, waitlistedAt: r.waitlistedAt }] : []));
}

/** Waitlist entries whose intake the coach has not marked seen, for the Questions nav badge. */
export async function countNewWaitlistEntries(db: Db): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(intakes)
    .innerJoin(checkouts, eq(checkouts.id, intakes.checkoutId))
    .where(and(listed(), isNull(intakes.seenAt)));
  return row?.n ?? 0;
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

/**
 * Marks the waitlist entries' intakes seen up to `upTo` (the sent time of the newest new entry the page showed, as
 * ISO), as markIntakesSeen does for a client's: one that arrived while the page was open stays new. With an audit row
 * holding the count only. Returns how many changed, 0 for a bad time.
 */
export async function markWaitlistSeen(db: Db, upTo: unknown, now: Date): Promise<number> {
  if (typeof upTo !== "string" || !ISO.test(upTo) || Number.isNaN(new Date(upTo).getTime())) return 0;
  // Compared at milliseconds, as the time came through a JS Date; passed as ISO text, as in markIntakesSeen.
  const updated = await db
    .update(intakes)
    .set({ seenAt: now })
    .where(
      and(
        isNull(intakes.seenAt),
        inArray(intakes.checkoutId, db.select({ id: checkouts.id }).from(checkouts).where(listed())),
        sql`date_trunc('milliseconds', ${intakes.submittedAt}) <= ${upTo}::timestamptz`,
      ),
    )
    .returning({ id: intakes.id });
  if (updated.length) await db.insert(auditLog).values({ action: "waitlist.seen", entity: "checkout", entityId: null, meta: { count: updated.length } });
  return updated.length;
}

export type DeleteWaitlistResult = { ok: true } | { ok: false; message: string };

/**
 * Deletes one waitlist entry, and its intake with it (intakes.checkout_id cascades), once its name (or the word delete) is typed to confirm,
 * with an audit row holding the id only. Only a row still on the waitlist: one paid since is the client's. Not while it
 * is paying through an offer (a session stored on it, or pending): that payment could still go through, with nothing
 * left to record it against.
 */
export async function deleteWaitlistEntry(db: Db, id: string, confirmName: string): Promise<DeleteWaitlistResult> {
  return db.transaction(async (tx): Promise<DeleteWaitlistResult> => {
    const [row] = await tx
      .select({ name: checkouts.name, status: checkouts.status, sessionId: checkouts.stripeSessionId, waitlistedAt: checkouts.waitlistedAt })
      .from(checkouts)
      .where(eq(checkouts.id, id))
      .for("update");
    if ((row?.status === "pending" && row.waitlistedAt) || (row?.status === "waitlist" && row.sessionId)) return { ok: false, message: PAYING };
    if (!row || row.status !== "waitlist") return { ok: false, message: "That waitlist entry no longer exists." };
    if (!confirmsDelete(confirmName, row.name)) return { ok: false, message: "Type the name exactly as shown, or the word delete, to confirm." };
    await tx.delete(checkouts).where(and(eq(checkouts.id, id), eq(checkouts.status, "waitlist"), isNull(checkouts.stripeSessionId)));
    await tx.insert(auditLog).values({ action: "waitlist.delete", entity: "checkout", entityId: id, meta: null });
    return { ok: true };
  });
}

/** The most waitlist entries one "Delete several" deletes, as many as the waitlist holds (WAITLIST_MAX). */
export const WAITLIST_DELETE_MAX = WAITLIST_MAX;

export type DeleteWaitlistEntriesResult = { ok: true; deleted: number; paying: number } | { ok: false; message: string };

/**
 * Deletes the waitlist entries ticked in "Delete several", with their intakes, once the word "delete" is typed, with an
 * audit row for each holding its id only, as deleteWaitlistEntry writes. The same rules as that: only a row still on
 * the waitlist, never one paying through an offer, which is skipped and counted in `paying`. One already gone, or paid
 * since, is skipped. Lets the coach clear a flood of entries without deleting them one at a time.
 */
export async function deleteWaitlistEntries(db: Db, ids: readonly string[], confirm: string): Promise<DeleteWaitlistEntriesResult> {
  const wanted = [...new Set(ids.map((id) => id.toLowerCase()))];
  if (wanted.length === 0) return { ok: false, message: "Tick the waitlist entries to delete." };
  if (wanted.length > WAITLIST_DELETE_MAX) return { ok: false, message: `Delete at most ${WAITLIST_DELETE_MAX} waitlist entries at a time.` };
  if (!isDeleteWord(confirm)) return { ok: false, message: "Type the word delete to confirm." };
  return db.transaction(async (tx): Promise<DeleteWaitlistEntriesResult> => {
    // Locked first, as deleteWaitlistEntry does, so a payment starting through an offer at the same moment runs before or after.
    const rows = await tx
      .select({ id: checkouts.id, status: checkouts.status, sessionId: checkouts.stripeSessionId, waitlistedAt: checkouts.waitlistedAt })
      .from(checkouts)
      .where(inArray(checkouts.id, wanted))
      .for("update");
    const paying = rows.filter((r) => (r.status === "pending" && r.waitlistedAt) || (r.status === "waitlist" && r.sessionId)).length;
    const due = rows.filter((r) => r.status === "waitlist" && !r.sessionId).map((r) => r.id);
    const gone = due.length
      ? await tx
          .delete(checkouts)
          .where(and(inArray(checkouts.id, due), eq(checkouts.status, "waitlist"), isNull(checkouts.stripeSessionId)))
          .returning({ id: checkouts.id })
      : [];
    if (gone.length === 0) return { ok: false, message: paying > 0 ? PAYING : "Those waitlist entries no longer exist." };
    await tx.insert(auditLog).values(gone.map((r) => ({ action: "waitlist.delete", entity: "checkout", entityId: r.id, meta: null })));
    return { ok: true, deleted: gone.length, paying };
  });
}
