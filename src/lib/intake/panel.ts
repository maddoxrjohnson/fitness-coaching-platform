import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { auditLog, checkouts, clients, intakes } from "../../db/schema";
import type { Db } from "../../db/types";
import { localDate, mainWeekdayOn } from "../checkins/schedule";
import { getSchedule } from "../checkins/schedule-store";
import { ageOn, dateParts, longDate } from "./dates";
import { BIRTH_DATE, type Question, questionsFor } from "./questions";
import { intakeNeededFor } from "./submit";
import { mintIntakeToken } from "./token";
import { waiverSha256, waiverTextFor } from "./waiver";

/** `under18`: a date of birth less than 18 years before today (coaching is for adults; the intake is taken anyway). */
export type IntakeAnswer = { id: string; label: string; answer: string | null; under18?: true };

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

/** A date answer: "14 March 2001, age 25" and whether that is under 18 on `today` (ISO); stored text that is not a date as it is. */
function shownDate(q: Question, value: string | string[] | undefined, today: string): IntakeAnswer {
  if (typeof value !== "string" || !dateParts(value)) return { id: q.id, label: q.label, answer: shown(q, value) };
  const age = ageOn(value, today);
  return { id: q.id, label: q.label, answer: `${longDate(value)}, age ${age}`, ...(age < 18 ? { under18: true as const } : {}) };
}

/**
 * The answers in the order the form asked them, with choices shown by their labels (weekdays as day names) and a date
 * of birth with the age on `today` (an ISO date).
 */
export function answersInOrder(formVersion: number, answers: Record<string, string | string[]>, today: string): IntakeAnswer[] {
  const questions = questionsFor(formVersion);
  if (!questions) return Object.entries(answers).map(([id, v]) => ({ id, label: id, answer: Array.isArray(v) ? v.join(", ") : v }));
  return questions.map((q) => (q.kind === "date" ? shownDate(q, answers[q.id], today) : { id: q.id, label: q.label, answer: shown(q, answers[q.id]) }));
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

/** Today in a time zone as ISO, or the UTC date when the zone is not one this runtime knows. */
function todayIn(now: Date, timeZone: string | null): string {
  try {
    if (timeZone) return localDate(now, timeZone);
  } catch {}
  return now.toISOString().slice(0, 10);
}

type IntakeRow = typeof intakes.$inferSelect;

/** An intake row as a CheckoutIntake, its ages on the date at `now` in the checkout's time zone. */
const checkoutIntake = (row: IntakeRow, timezone: string | null, now: Date): CheckoutIntake => ({
  id: row.id,
  submittedAt: row.submittedAt,
  seenAt: row.seenAt,
  answers: answersInOrder(row.formVersion, row.answers, todayIn(now, timezone)),
  askedWeekday: row.checkinWeekday,
  waiver: { signedName: row.signedName, signedAt: row.signedAt, version: row.waiverVersion, ...signedWaiver(row.waiverVersion, row.waiverSha256) },
});

/**
 * The intake sent through a checkout's link, read by the checkout's id; null when none came. Ages are on the date at
 * `now` in the time zone given at checkout (a waitlist entry has no client yet).
 */
export async function getIntakeByCheckout(db: Db, checkoutId: string, now: Date): Promise<CheckoutIntake | null> {
  const [found] = await db
    .select({ row: intakes, timezone: checkouts.timezone })
    .from(intakes)
    .innerJoin(checkouts, eq(checkouts.id, intakes.checkoutId))
    .where(eq(intakes.checkoutId, checkoutId));
  return found ? checkoutIntake(found.row, found.timezone, now) : null;
}

/**
 * getIntakeByCheckout for many checkouts in one query, keyed by checkout id; a checkout with no intake is left out.
 * The waitlist lists every entry's intake, and a query per entry slowed the page as the list grew.
 */
export async function getIntakesByCheckouts(db: Db, checkoutIds: readonly string[], now: Date): Promise<Map<string, CheckoutIntake>> {
  const out = new Map<string, CheckoutIntake>();
  if (checkoutIds.length === 0) return out;
  const rows = await db
    .select({ row: intakes, timezone: checkouts.timezone })
    .from(intakes)
    .innerJoin(checkouts, eq(checkouts.id, intakes.checkoutId))
    .where(inArray(intakes.checkoutId, [...checkoutIds]));
  for (const { row, timezone } of rows) if (row.checkoutId) out.set(row.checkoutId, checkoutIntake(row, timezone, now));
  return out;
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
          answers: answersInOrder(latest.formVersion, latest.answers, localDate(now, c.timezone)),
          askedWeekday: latest.checkinWeekday,
          waiver: { signedName: latest.signedName, signedAt: latest.signedAt, version: latest.waiverVersion, ...signedWaiver(latest.waiverVersion, latest.waiverSha256) },
        }
      : null,
    currentWeekday: mainWeekdayOn(schedule, localDate(now, c.timezone)),
    canMakeLink,
  };
}

/**
 * The date of birth from the client's newest intake that has one (ISO), or null. The plan editor starts an empty plan
 * date of birth from it.
 */
export async function intakeBirthDate(db: Db, clientId: string): Promise<string | null> {
  const rows = await db.select({ answers: intakes.answers }).from(intakes).where(eq(intakes.clientId, clientId)).orderBy(desc(intakes.submittedAt));
  for (const r of rows) {
    const v = r.answers[BIRTH_DATE];
    if (typeof v === "string" && dateParts(v)) return v;
  }
  return null;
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
