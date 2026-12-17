import { and, asc, desc, eq } from "drizzle-orm";
import { auditLog, clientWeeks, clients, importedPlanLog } from "../../db/schema";
import type { Db } from "../../db/types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_PHASE = 60;
export const MAX_WEEK_NOTES = 2000;

export type ClientWeekNote = { week: number; phase: string | null; notes: string | null };

/** The coach's phase and notes per week, by week. */
export async function listClientWeeks(db: Db, clientId: string): Promise<ClientWeekNote[]> {
  return db
    .select({ week: clientWeeks.week, phase: clientWeeks.phase, notes: clientWeeks.notes })
    .from(clientWeeks)
    .where(eq(clientWeeks.clientId, clientId))
    .orderBy(asc(clientWeeks.week));
}

export type ImportedLogRow = typeof importedPlanLog.$inferSelect;

/** Change-log rows imported from an old sheet, newest start week first. */
export async function listImportedLog(db: Db, clientId: string): Promise<ImportedLogRow[]> {
  return db
    .select()
    .from(importedPlanLog)
    .where(eq(importedPlanLog.clientId, clientId))
    .orderBy(desc(importedPlanLog.fromWeek), desc(importedPlanLog.position));
}

type SaveResult = { ok: true; changed: boolean } | { ok: false; message?: string; errors?: Record<string, string> };

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/**
 * Saves the coach's phase and notes for one week; empty text clears a field. The audit row says which fields are set,
 * never what they say.
 */
export async function saveClientWeek(db: Db, clientId: string, raw: { week: unknown; phase: unknown; notes: unknown }): Promise<SaveResult> {
  if (!UUID.test(clientId)) return { ok: false, message: "That client no longer exists." };
  const week = Number(raw.week);
  // Any app week: they run on past the sheet's 52 blocks. The cap only keeps the number in a Postgres integer.
  if (!Number.isInteger(week) || week < 1 || week > 2_147_483_647) return { ok: false, message: "That week is not one of the client's weeks." };
  const phase = text(raw.phase).replace(/\s+/g, " ");
  const notes = text(raw.notes);
  const errors: Record<string, string> = {};
  if (phase.length > MAX_PHASE) errors.phase = `Use at most ${MAX_PHASE} characters`;
  if (notes.length > MAX_WEEK_NOTES) errors.notes = `Use at most ${MAX_WEEK_NOTES} characters`;
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  const value = { phase: phase || null, notes: notes || null };

  return db.transaction(async (tx): Promise<SaveResult> => {
    const [client] = await tx.select({ id: clients.id }).from(clients).where(eq(clients.id, clientId)).for("update");
    if (!client) return { ok: false, message: "That client no longer exists." };
    const [before] = await tx
      .select({ phase: clientWeeks.phase, notes: clientWeeks.notes })
      .from(clientWeeks)
      .where(and(eq(clientWeeks.clientId, clientId), eq(clientWeeks.week, week)));
    if ((before?.phase ?? null) === value.phase && (before?.notes ?? null) === value.notes) return { ok: true, changed: false };
    await tx
      .insert(clientWeeks)
      .values({ clientId, week, ...value })
      .onConflictDoUpdate({ target: [clientWeeks.clientId, clientWeeks.week], set: { ...value, updatedAt: new Date() } });
    await tx.insert(auditLog).values({
      action: "client.week",
      entity: "client",
      entityId: clientId,
      meta: { week, hasPhase: value.phase !== null, hasNotes: value.notes !== null },
    });
    return { ok: true, changed: true };
  });
}
