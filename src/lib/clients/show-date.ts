import { eq } from "drizzle-orm";
import { auditLog, clients } from "../../db/schema";
import type { Db } from "../../db/types";
import { isUuid } from "../../db/uuid";
import { isRealDate } from "../checkins/schedule";

type SetResult = { ok: true; changed: boolean; set: boolean } | { ok: false; message?: string; errors?: Record<string, string> };

/** Saves the client's show date (YYYY-MM-DD); an empty value clears it. The audit row says whether one is set, never the date. */
export async function setShowDate(db: Db, clientId: string, raw: unknown): Promise<SetResult> {
  if (!isUuid(clientId)) return { ok: false, message: "That client no longer exists." };
  const text = typeof raw === "string" ? raw.trim() : "";
  if (text !== "" && !isRealDate(text)) return { ok: false, errors: { showDate: "Pick a real date, or leave it empty" } };
  const value = text === "" ? null : text;
  return db.transaction(async (tx): Promise<SetResult> => {
    const [client] = await tx.select({ showDate: clients.showDate }).from(clients).where(eq(clients.id, clientId)).for("update");
    if (!client) return { ok: false, message: "That client no longer exists." };
    if (client.showDate === value) return { ok: true, changed: false, set: value !== null };
    await tx.update(clients).set({ showDate: value, updatedAt: new Date() }).where(eq(clients.id, clientId));
    await tx.insert(auditLog).values({
      action: "client.show_date",
      entity: "client",
      entityId: clientId,
      meta: { hadDate: client.showDate !== null, hasDate: value !== null },
    });
    return { ok: true, changed: true, set: value !== null };
  });
}
