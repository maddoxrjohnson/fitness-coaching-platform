import { and, desc, eq, inArray, lte } from "drizzle-orm";
import type { Db } from "../../db/types";
import { auditLog, checkins, planVersions } from "../../db/schema";
import { type Plan, withDefaults } from "../plan/types";

/** The audit actions that write a plan version to the client's sheet, each with the version in `meta.planVersion`. */
const SHEET_WRITES = ["sheet.update", "sheet.convert", "sheet.draft.make"];

/**
 * The plan the client's sheet showed when their latest check-in arrived, the baseline Update sheet highlights changes
 * against. The version is the one the newest sheet write (an update, a conversion or a draft) at or before the check-in
 * recorded; failing that, the newest saved plan version at or before it. `none` says why there is no baseline: no
 * check-in yet, or no plan known at that time. `checkin` is the latest check-in's arrival and, for an imported one, its
 * due date, so the caller can name its day as the app does (`checkinLocalDate`).
 */
export async function highlightBaseline(db: Db, clientId: string): Promise<{ plan: Plan; version: number; checkin: { receivedAt: Date; dueDate: string | null } } | { none: string }> {
  const [checkin] = await db.select({ receivedAt: checkins.receivedAt, dueDate: checkins.dueDate }).from(checkins).where(eq(checkins.clientId, clientId)).orderBy(desc(checkins.receivedAt)).limit(1);
  if (!checkin) return { none: "no check-in yet" };
  const checkinAt = checkin.receivedAt;

  const writes = await db
    .select({ meta: auditLog.meta })
    .from(auditLog)
    .where(and(eq(auditLog.entity, "client"), eq(auditLog.entityId, clientId), inArray(auditLog.action, SHEET_WRITES), lte(auditLog.at, checkinAt)))
    .orderBy(desc(auditLog.at));
  const written = writes.map((w) => (w.meta as { planVersion?: unknown } | null)?.planVersion).find((v): v is number => typeof v === "number" && Number.isInteger(v));

  const [row] =
    written !== undefined
      ? await db.select({ version: planVersions.version, data: planVersions.data }).from(planVersions).where(and(eq(planVersions.clientId, clientId), eq(planVersions.version, written))).limit(1)
      : await db
          .select({ version: planVersions.version, data: planVersions.data })
          .from(planVersions)
          .where(and(eq(planVersions.clientId, clientId), lte(planVersions.createdAt, checkinAt)))
          .orderBy(desc(planVersions.version))
          .limit(1);
  if (!row) return { none: written !== undefined ? `plan v${written}, on the sheet at the last check-in, no longer exists` : "no plan was saved before the last check-in" };
  return { plan: withDefaults(row.data), version: row.version, checkin };
}
