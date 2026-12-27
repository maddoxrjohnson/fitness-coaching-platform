import { and, eq, sql } from "drizzle-orm";
import { checkouts, clients, intakes } from "../../db/schema";
import { lockEmail } from "../applications/convert";
import { canonicalZone } from "../applications/validate";
import type { Db } from "../../db/types";
import { INTAKE_FORM_VERSION } from "./questions";
import { hashIntakeToken } from "./token";
import { type IntakeErrors, validateIntake } from "./validate";
import { WAIVER } from "./waiver";

/**
 * What an /intake link shows. invalid: no checkout has this token (a wrong or replaced link, or a checkout deleted
 * after a failed bank payment). confirming: Stripe has not told us about the payment yet. repeat: a returning client,
 * who needs no form. submitted: this checkout's intake is in. waitlisted: a waitlist entry's intake is in (nothing is
 * paid yet). expired: no intake came within INTAKE_LINK_TTL_MS of the link being made (in place of form or
 * confirming), so the payer asks the coach for a new one. form: ask the questions.
 */
export type IntakeLinkState = "invalid" | "confirming" | "repeat" | "submitted" | "waitlisted" | "expired" | "form";

/**
 * How long an unused link works, from when its token was made (`checkouts.intake_token_at`: the checkout's start, or the
 * coach's last "New intake link"). The token sits in Stripe's success_url and in request logs, so it must not work for
 * ever.
 */
export const INTAKE_LINK_TTL_MS = 14 * 86_400_000;

/** What an intake link's form can say about its payment. */
export type IntakePayment = "waitlist" | "settling" | "paid";

type LinkedCheckout = {
  id: string;
  email: string;
  status: "open" | "pending" | "paid" | "waitlist";
  createdAt: Date;
  intakeNeeded: boolean | null;
  intakeTokenAt: Date;
  timezone: string;
};

/**
 * A returning client skips the intake: one with this email who was a client before this checkout was made (not one the
 * webhook made for it), is not lapsed or archived, and is at plan in progress or active, or has an intake on file.
 * Lapsed and archived clients coming back get the form again. Read through intakeNeededFor, which keeps the decision
 * made when the checkout was paid (or started settling), so a later stage change does not flip it.
 */
async function isRepeatBuyer(db: Db, checkout: Pick<LinkedCheckout, "email" | "createdAt">): Promise<boolean> {
  const [row] = await db
    .select({ id: clients.id })
    .from(clients)
    .where(
      and(
        sql`lower(${clients.email}) = lower(${checkout.email})`,
        sql`${clients.createdAt} < ${checkout.createdAt.toISOString()}::timestamptz`,
        sql`${clients.status} not in ('lapsed', 'archived')`,
        sql`(${clients.status} in ('plan_in_progress', 'active') or exists (select 1 from ${intakes} where ${intakes.clientId} = ${clients.id}))`,
      ),
    )
    .limit(1);
  return Boolean(row);
}

/**
 * Whether the checkout's payer is asked for the intake: the decision recorded when it became pending or paid (the
 * Stripe webhook, src/lib/billing/session-events.ts), or, for a row without one (open, or from before the column), the rule now.
 */
export async function intakeNeededFor(db: Db, checkout: Pick<LinkedCheckout, "email" | "createdAt" | "intakeNeeded">): Promise<boolean> {
  return checkout.intakeNeeded ?? !(await isRepeatBuyer(db, checkout));
}

/**
 * The state for a checkout found by its link, in the order the page decides it. Past the link's time, only the states
 * that would show the form or the payment wait become expired: a sent intake still shows as received, and a returning
 * client's no-form page stays (it shows nothing of theirs, and the coach can make no new link for it). An open
 * checkout has no intake (one is taken only from pending, paid or a waitlist entry), so it skips the read. A waitlist
 * entry always gets the form (it was saved asking for one), and once it is in, says so.
 */
async function stateOf(db: Db, checkout: LinkedCheckout | undefined, now: Date): Promise<IntakeLinkState> {
  if (!checkout) return "invalid";
  const expired = now.getTime() - checkout.intakeTokenAt.getTime() > INTAKE_LINK_TTL_MS;
  if (checkout.status === "open") return expired ? "expired" : "confirming";
  const [done] = await db.select({ id: intakes.id }).from(intakes).where(eq(intakes.checkoutId, checkout.id));
  if (checkout.status === "waitlist") return done ? "waitlisted" : expired ? "expired" : "form";
  if (done) return "submitted";
  if (!(await intakeNeededFor(db, checkout))) return "repeat";
  return expired ? "expired" : "form";
}

const linked = {
  id: checkouts.id,
  email: checkouts.email,
  status: checkouts.status,
  createdAt: checkouts.createdAt,
  intakeNeeded: checkouts.intakeNeeded,
  intakeTokenAt: checkouts.intakeTokenAt,
  timezone: checkouts.timezone,
};

/** The day the checkout's link stops working, as the payer's calendar has it: "January 6". */
function lastDayOf({ intakeTokenAt, timezone }: Pick<LinkedCheckout, "intakeTokenAt" | "timezone">): string {
  const end = new Date(intakeTokenAt.getTime() + INTAKE_LINK_TTL_MS);
  return new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", timeZone: canonicalZone(timezone) ?? "UTC" }).format(end);
}

/**
 * What the /intake page shows for a link's token at `now`, and what its form says about the payment: `waitlist`, none was
 * taken; `settling`, a bank payment is on its way; `paid`, it went through. `lastDay` is the day the link stops working.
 * Both are null for a link that is not known or not paid yet. Reads only.
 */
export async function intakeLink(db: Db, token: unknown, now: Date = new Date()): Promise<{ state: IntakeLinkState; payment: IntakePayment | null; lastDay: string | null }> {
  const hash = hashIntakeToken(token);
  const [checkout] = hash ? await db.select(linked).from(checkouts).where(eq(checkouts.intakeTokenHash, hash)) : [];
  const state = await stateOf(db, checkout, now);
  if (!checkout || checkout.status === "open") return { state, payment: null, lastDay: null };
  return { state, payment: checkout.status === "pending" ? "settling" : checkout.status, lastDay: lastDayOf(checkout) };
}

/** What the /intake page shows for a link's token at `now`. Reads only. */
export async function intakeLinkState(db: Db, token: unknown, now: Date = new Date()): Promise<IntakeLinkState> {
  return (await intakeLink(db, token, now)).state;
}

type SubmitResult =
  /** `waitlisted`: the intake joined a waitlist entry, so nothing is paid and no client is linked. */
  | { ok: true; waitlisted?: true }
  | { ok: false; state: Exclude<IntakeLinkState, "form"> }
  /** The form was signed against a waiver other than the current one (it changed while the page was open). */
  | { ok: false; waiverChanged: true }
  | { ok: false; errors: IntakeErrors };

/**
 * Saves a payer's intake and waiver signature, once per checkout. In one transaction that locks the checkout row
 * first, as the webhook's paid-checkout handling does, so the two run one after the other: whichever comes second links
 * the client and seeds the check-in schedule through site_link_intake (drizzle/0024_site_link_intake.sql): here, when
 * the checkout is already paid; otherwise sessionPaid in src/lib/billing/session-events.ts. Every check the page made is
 * made again under the lock. `raw.waiverVersion` and `raw.waiverSha256` are the version and text hash the page showed; if
 * either differs from the current waiver the form is refused, so nobody signs a text they were not shown (the hash
 * catches a text edited without a new version).
 */
export async function submitIntake(db: Db, token: unknown, raw: Record<string, unknown>, now: Date = new Date()): Promise<SubmitResult> {
  const hash = hashIntakeToken(token);
  if (!hash) return { ok: false, state: "invalid" };
  return db.transaction(async (tx): Promise<SubmitResult> => {
    // A waitlist entry's email lock comes first, the order joinWaitlist takes it in (email, then rows), so an intake
    // sent while the same person re-sends the checkout form cannot have its row deleted under it as "unstarted".
    const [peek] = await tx
      .select({ email: checkouts.email, status: checkouts.status })
      .from(checkouts)
      .where(eq(checkouts.intakeTokenHash, hash));
    if (peek?.status === "waitlist") await lockEmail(tx, peek.email);
    const [checkout] = await tx
      .select({ ...linked, clientId: checkouts.clientId })
      .from(checkouts)
      .where(eq(checkouts.intakeTokenHash, hash))
      .for("update");
    // Under the lock, so a link that expires (or is replaced) while the form is open takes no intake.
    const state = await stateOf(tx, checkout, now);
    if (state !== "form") return { ok: false, state };
    if (raw.waiverVersion !== String(WAIVER.version) || raw.waiverSha256 !== WAIVER.sha256) return { ok: false, waiverChanged: true };

    const checked = validateIntake(raw, now);
    if (!checked.ok) return { ok: false, errors: checked.errors };
    const { answers, checkinWeekday, signedName } = checked.value;

    // Plain SQL naming only these columns: the hosted site's role may insert no others (scripts/site-role.sql), and
    // drizzle's insert names every column. The client is linked by site_link_intake, never here.
    const at = now.toISOString();
    await tx.execute(sql`
      insert into intakes (checkout_id, form_version, answers, checkin_weekday, waiver_version, waiver_sha256, signed_name, signed_at, submitted_at)
      values (${checkout.id}, ${INTAKE_FORM_VERSION}, ${JSON.stringify(answers)}::jsonb, ${checkinWeekday}, ${WAIVER.version}, ${WAIVER.sha256}, ${signedName}, ${at}::timestamptz, ${at}::timestamptz)`);
    // A waitlist entry has no client yet: its intake waits, unlinked, for the coach to offer a spot.
    if (checkout.status === "paid") await tx.execute(sql`select site_link_intake(${checkout.id}::uuid, ${at}::timestamptz)`);
    return checkout.status === "waitlist" ? { ok: true, waitlisted: true } : { ok: true };
  });
}
