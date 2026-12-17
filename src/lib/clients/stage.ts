import { eq } from "drizzle-orm";
import { auditLog, clients } from "../../db/schema";
import type { Db } from "../../db/types";
import { localDate } from "../checkins/schedule";
import { type Stage, STAGES } from "./stage-labels";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Stages where coaching has ended; the 12-month deletion clock runs from the move into one of them. */
const ENDED: readonly string[] = ["lapsed", "archived"];

const isStage = (v: unknown): v is Stage => typeof v === "string" && (STAGES as readonly string[]).includes(v);

type StageResult = { ok: true; changed: boolean } | { ok: false; message: string };

/** The client's stage, or null when there is no such client. */
export async function getClientStage(db: Db, clientId: string): Promise<(typeof clients.$inferSelect)["status"] | null> {
  if (!UUID.test(clientId)) return null;
  const [c] = await db.select({ status: clients.status }).from(clients).where(eq(clients.id, clientId));
  return c?.status ?? null;
}

/**
 * Sets the client's stage and audits {from, to}. Never touches billing_lapsed, which payments own. With `expectedFrom`,
 * changes nothing unless the client is at that stage when its row is locked. A move into lapsed or archived sets
 * coaching_ended_on to today in the client's zone, a move between those two keeps it, and any other move clears it.
 */
export async function setClientStage(db: Db, clientId: string, raw: unknown, expectedFrom?: Stage): Promise<StageResult> {
  if (!UUID.test(clientId)) return { ok: false, message: "That client no longer exists." };
  if (!isStage(raw)) return { ok: false, message: "Pick a stage." };
  const stage = raw;
  return db.transaction(async (tx): Promise<StageResult> => {
    const [c] = await tx
      .select({ status: clients.status, timezone: clients.timezone, coachingEndedOn: clients.coachingEndedOn })
      .from(clients)
      .where(eq(clients.id, clientId))
      .for("update");
    if (!c) return { ok: false, message: "That client no longer exists." };
    if (expectedFrom && c.status !== expectedFrom) return { ok: false, message: "That client's stage has changed." };
    if (c.status === stage) return { ok: true, changed: false };
    const now = new Date();
    const kept = ENDED.includes(c.status) ? c.coachingEndedOn : null;
    const coachingEndedOn = ENDED.includes(stage) ? kept ?? localDate(now, c.timezone) : null;
    await tx.update(clients).set({ status: stage, coachingEndedOn, updatedAt: now }).where(eq(clients.id, clientId));
    await tx.insert(auditLog).values({ action: "client.stage", entity: "client", entityId: clientId, meta: { from: c.status, to: stage } });
    return { ok: true, changed: true };
  });
}
