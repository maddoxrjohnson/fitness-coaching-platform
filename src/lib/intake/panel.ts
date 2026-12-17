import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { auditLog, checkouts, clients, intakes } from "../../db/schema";
import type { Db } from "../../db/types";
import { localDate, mainWeekdayOn } from "../checkins/schedule";
import { getSchedule } from "../checkins/schedule-store";
import { type Question, questionsFor } from "./questions";
import { intakeNeededFor } from "./submit";
import { mintIntakeToken } from "./token";
import { waiverSha256, waiverTextFor } from "./waiver";

export type IntakeAnswer = { id: string; label: string; answer: string | null };

export type IntakeWaiver = {
  signedName: string;
  signedAt: Date;
  version: number;
  /** The exact text signed; null when this code does not know the version or its text does not match the stored hash. */
  text: string | null;
  problem: "unknown_version" | "text_mismatch" | null;
};

export type IntakePanel = {
  /** The client's latest intake, or null when none is on file. */
  intake: {
    id: string;
    submittedAt: Date;
    /** Any of the client's intakes the coach has not marked read. */
    unseen: boolean;
    /** In form order, a blank optional answer as null. An unknown form version lists the stored answers by id. */
    answers: IntakeAnswer[];
    /** The check-in day asked for, 0 = Sunday ... 6 = Saturday. */
    askedWeekday: number;
    waiver: IntakeWaiver;
  } | null;
  /** The main check-in weekday by the client's schedule today, or null with no schedule. */
  currentWeekday: number | null;
  /** A paid or pending checkout of the client is waiting for an intake (any older one shown is from an earlier payment). */
  canMakeLink: boolean;
};

const shown = (q: Question, value: string | string[] | undefined): string | null => {
  if (value === undefined || value === "" || (Array.isArray(value) && value.length === 0)) return null;
  const values = Array.isArray(value) ? value : [value];
  const options = q.kind === "choice" || q.kind === "multi" ? q.options : null;
  return values.map((v) => options?.find((o) => o.value === v)?.label ?? v).join(", ");
};

/** The answers in the order the form asked them, with choices shown by their labels (weekdays as day names). */
export function answersInOrder(formVersion: number, answers: Record<string, string | string[]>): IntakeAnswer[] {
  const questions = questionsFor(formVersion);
  if (!questions) return Object.entries(answers).map(([id, v]) => ({ id, label: id, answer: Array.isArray(v) ? v.join(", ") : v }));
  return questions.map((q) => ({ id: q.id, label: q.label, answer: shown(q, answers[q.id]) }));
}

/** The waiver a signature signed, checked against the hash stored with it. */
export function signedWaiver(version: number, sha256: string): Pick<IntakeWaiver, "text" | "problem"> {
  const text = waiverTextFor(version);
  if (text === null) return { text: null, problem: "unknown_version" };
  if (waiverSha256(text) !== sha256) return { text: null, problem: "text_mismatch" };
  return { text, problem: null };
}

/** One checkout's intake, for a waitlist entry, which has no client yet (the Questions page's Waitlist section). */
export type CheckoutIntake = {
  id: string;
  submittedAt: Date;
  /** When the coach marked it seen; null is new. */
  seenAt: Date | null;
  answers: IntakeAnswer[];
  askedWeekday: number;
  waiver: IntakeWaiver;
};

/** The intake sent through a checkout's link, read by the checkout's id; null when none came. */
export async function getIntakeByCheckout(db: Db, checkoutId: string): Promise<CheckoutIntake | null> {
  const [row] = await db.select().from(intakes).where(eq(intakes.checkoutId, checkoutId));
  if (!row) return null;
  return {
    id: row.id,
    submittedAt: row.submittedAt,
    seenAt: row.seenAt,
    answers: answersInOrder(row.formVersion, row.answers),
    askedWeekday: row.checkinWeekday,
    waiver: { signedName: row.signedName, signedAt: row.signedAt, version: row.waiverVersion, ...signedWaiver(row.waiverVersion, row.waiverSha256) },
  };
}

/**
 * The checkout a new intake link would be for: the client's newest paid checkout, or pending one (a bank payment
 * settling) under their email, whose payer is asked for the intake (intakeNeededFor) and has not sent it. A later
 * repeat purchase does not hide an earlier one still waiting, but the search stops at the newest checkout that has an
 * intake: one sent since makes an older stint's missing intake moot. Null when there is none. With `lock`, the rows looked at
 * are locked FOR UPDATE, as the intake submit locks its checkout, so a submit at the same moment runs before or after.
 */
async function checkoutNeedingIntake(db: Db, clientId: string, lock = false): Promise<string | null> {
  const [c] = await db.select({ email: clients.email }).from(clients).where(eq(clients.id, clientId));
  if (!c) return null;
  const pendingByEmail = c.email
    ? and(isNull(checkouts.clientId), eq(checkouts.status, "pending"), sql`lower(${checkouts.email}) = lower(${c.email})`)
    : undefined;
  const query = db
    .select({
      id: checkouts.id,
      email: checkouts.email,
      createdAt: checkouts.createdAt,
      intakeNeeded: checkouts.intakeNeeded,
      // Written out: inside a select list Drizzle leaves column names unqualified, which the subquery would misread.
      hasIntake: sql<boolean>`exists (select 1 from intakes i where i.checkout_id = checkouts.id)`,
    })
    .from(checkouts)
    .where(
      and(
        inArray(checkouts.status, ["paid", "pending"]),
        or(eq(checkouts.clientId, clientId), pendingByEmail),
      ),
    )
    .orderBy(desc(checkouts.createdAt));
  for (const row of lock ? await query.for("update", { of: checkouts }) : await query) {
    if (row.hasIntake) return null;
    if (await intakeNeededFor(db, row)) return row.id;
  }
  return null;
}

/** What the client page's Intake panel shows, or null when the client has no intake and no link to make. */
export async function getIntakePanel(db: Db, clientId: string, now: Date): Promise<IntakePanel | null> {
  const [c] = await db.select({ timezone: clients.timezone }).from(clients).where(eq(clients.id, clientId));
  if (!c) return null;
  const rows = await db.select().from(intakes).where(eq(intakes.clientId, clientId)).orderBy(desc(intakes.submittedAt));
  const canMakeLink = (await checkoutNeedingIntake(db, clientId)) !== null;
  const latest = rows[0];
  if (!latest && !canMakeLink) return null;
  const schedule = { timezone: c.timezone, rules: await getSchedule(db, clientId) };
  return {
    intake: latest
      ? {
          id: latest.id,
          submittedAt: latest.submittedAt,
          unseen: rows.some((r) => r.seenAt === null),
          answers: answersInOrder(latest.formVersion, latest.answers),
          askedWeekday: latest.checkinWeekday,
          waiver: { signedName: latest.signedName, signedAt: latest.signedAt, version: latest.waiverVersion, ...signedWaiver(latest.waiverVersion, latest.waiverSha256) },
        }
      : null,
    currentWeekday: mainWeekdayOn(schedule, localDate(now, c.timezone)),
    canMakeLink,
  };
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

/**
 * Marks the client's intakes read up to `upTo` (the sent time of the intake the panel showed, as ISO), clearing them
 * from the "New intake" banner; one sent while the page was open stays new. Returns how many changed, 0 for a bad time.
 */
export async function markIntakesSeen(db: Db, clientId: string, upTo: unknown, now: Date): Promise<number> {
  if (typeof upTo !== "string" || !ISO.test(upTo) || Number.isNaN(new Date(upTo).getTime())) return 0;
  // Compared at milliseconds, as the time came through a JS Date. Passed as ISO text: postgres-js cannot bind a raw Date
  // inside a sql`` template.
  const updated = await db
    .update(intakes)
    .set({ seenAt: now })
    .where(and(eq(intakes.clientId, clientId), isNull(intakes.seenAt), sql`date_trunc('milliseconds', ${intakes.submittedAt}) <= ${upTo}::timestamptz`))
    .returning({ id: intakes.id });
  if (updated.length) await db.insert(auditLog).values({ action: "intake.seen", entity: "client", entityId: clientId, meta: { count: updated.length } });
  return updated.length;
}

/**
 * A fresh /intake link token for the client's checkout that still needs an intake (see checkoutNeedingIntake),
 * replacing the stored hash so any older link stops working. Returns the token to show once, or null when no checkout
 * needs one. The check, the new hash and the audit row are one transaction. Nothing is sent to anyone; the coach copies
 * the link and sends it.
 */
export async function newIntakeLink(db: Db, clientId: string, now: Date = new Date()): Promise<string | null> {
  return db.transaction(async (tx) => {
    const checkoutId = await checkoutNeedingIntake(tx, clientId, true);
    if (!checkoutId) return null;
    const token = await mintIntakeToken(tx, checkoutId, now);
    if (token) await tx.insert(auditLog).values({ action: "intake.link", entity: "checkout", entityId: checkoutId, meta: { clientId } });
    return token;
  });
}
