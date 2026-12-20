import { asc, count, desc, eq, inArray, sql } from "drizzle-orm";
import { applications, auditLog, clients, payments } from "../../db/schema";
import type { Db } from "../../db/types";
import { currentPayments } from "../billing/summary";
import { type ApplicationInput, MAX_COACH_NOTE } from "./validate";

export type ApplicationStatus = (typeof applications.$inferSelect)["status"];
export type ClientStage = (typeof clients.$inferSelect)["status"];

export type ApplicationRow = ApplicationInput & {
  id: string;
  status: ApplicationStatus;
  clientId: string | null;
  coachNote: string | null;
  createdAt: Date;
};

export type PipelineClient = {
  id: string;
  name: string;
  startDate: string | null;
  status: ClientStage;
  /** Client-local date paid up to; null when no payment is recorded. */
  paidThrough: string | null;
  /**
   * The plan of the client's current payment, as the Billing panel reads it (billing/summary.ts currentPayments: the
   * latest, or a running subscription's over a later one-off linked from Stripe); null when none is recorded.
   */
  plan: "monthly" | "upfront" | null;
};

export type Pipeline = {
  /** New applications (oldest waiting first), then reviewed ones (newest first). */
  applied: ApplicationRow[];
  /** Declined and archived applications, newest first. */
  closedApplications: ApplicationRow[];
  /** Every client, by name. Clients at "applied" (the column default) are shown with the applications. */
  clients: PipelineClient[];
  /**
   * The latest recorded-at among the sign-up payments (those a checkout recorded) behind the shown plans, or null when
   * there are none. Opening the page marks payments seen up to this, which clears the "new payments" notice.
   */
  paymentsRecordedUpTo: Date | null;
};

/** Everything the Pipeline page shows on `now`. Converted applications are shown through their client. */
export async function listPipeline(db: Db, now: Date): Promise<Pipeline> {
  const fresh = await db.select().from(applications).where(eq(applications.status, "new")).orderBy(asc(applications.createdAt));
  const seen = await db.select().from(applications).where(eq(applications.status, "reviewed")).orderBy(desc(applications.createdAt));
  const closedApplications = await db
    .select()
    .from(applications)
    .where(inArray(applications.status, ["declined", "archived"]))
    .orderBy(desc(applications.createdAt));
  const rows = await db
    .select({
      id: clients.id,
      name: clients.displayName,
      startDate: clients.startDate,
      status: clients.status,
      paidThrough: clients.paidThrough,
      billingLapsed: clients.billingLapsed,
      timezone: clients.timezone,
    })
    .from(clients)
    .orderBy(asc(clients.displayName));
  const plans = await currentPayments(db, rows, now);
  // The latest recorded-at over each client's sign-up payments (those a checkout recorded; renewals are not counted as
  // new payments, so they never move the seen mark).
  const latest = await db
    .selectDistinctOn([payments.clientId], {
      clientId: payments.clientId,
      recordedUpTo: sql<Date | null>`max(${payments.recordedAt}) filter (where ${payments.source} = 'checkout') over (partition by ${payments.clientId})`.mapWith(
        payments.recordedAt,
      ),
    })
    .from(payments)
    .orderBy(payments.clientId, desc(payments.paidAt), desc(payments.recordedAt));
  const paymentsRecordedUpTo = latest.reduce<Date | null>((max, p) => (!p.recordedUpTo || (max && max >= p.recordedUpTo) ? max : p.recordedUpTo), null);
  return {
    applied: [...fresh, ...seen],
    closedApplications,
    clients: rows.map((c) => ({
      id: c.id,
      name: c.name,
      startDate: c.startDate,
      status: c.status,
      paidThrough: c.paidThrough,
      plan: plans.get(c.id)?.kind ?? null,
    })),
    paymentsRecordedUpTo,
  };
}

/** The applications converted into or linked to this client, oldest first. */
export async function listClientApplications(db: Db, clientId: string): Promise<ApplicationRow[]> {
  return db.select().from(applications).where(eq(applications.clientId, clientId)).orderBy(asc(applications.createdAt));
}

/** Statuses the coach sets by hand. "converted" is set only by convert or link. */
export type ManualStatus = "reviewed" | "declined" | "archived";

/**
 * Sets an application's status and audits the change. A converted application is never changed here; reviewed is
 * also how a declined or archived one is reopened. Returns false when there is no such application or it is converted.
 */
export async function setApplicationStatus(db: Db, id: string, status: ManualStatus): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [app] = await tx.select({ status: applications.status }).from(applications).where(eq(applications.id, id)).for("update");
    if (!app || app.status === "converted") return false;
    if (app.status === status) return true;
    await tx.update(applications).set({ status }).where(eq(applications.id, id));
    await tx.insert(auditLog).values({ action: "application.status", entity: "application", entityId: id, meta: { from: app.status, to: status } });
    return true;
  });
}

type NoteResult = { ok: true; changed: boolean } | { ok: false; message: string };

/** Saves the coach's private note on an application; empty clears it. The audit row never holds the note. */
export async function saveApplicationNote(db: Db, id: string, raw: unknown): Promise<NoteResult> {
  const text = typeof raw === "string" ? raw.replace(/\r\n/g, "\n").trim() : "";
  if (text.length > MAX_COACH_NOTE) return { ok: false, message: `Keep the note under ${MAX_COACH_NOTE} characters.` };
  const value = text === "" ? null : text;
  return db.transaction(async (tx): Promise<NoteResult> => {
    const [app] = await tx.select({ coachNote: applications.coachNote }).from(applications).where(eq(applications.id, id)).for("update");
    if (!app) return { ok: false, message: "That application no longer exists." };
    if (app.coachNote === value) return { ok: true, changed: false };
    await tx.update(applications).set({ coachNote: value }).where(eq(applications.id, id));
    await tx.insert(auditLog).values({ action: "application.note", entity: "application", entityId: id, meta: { hasNote: value !== null } });
    return { ok: true, changed: true };
  });
}

/** How many applications are still waiting to be read. */
export async function countNewApplications(db: Db): Promise<number> {
  const [row] = await db.select({ n: count() }).from(applications).where(eq(applications.status, "new"));
  return row?.n ?? 0;
}
