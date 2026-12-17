import { eq, isNotNull } from "drizzle-orm";
import type { Db } from "../../db/types";
import { auditLog, clients } from "../../db/schema";
import { sameName } from "./export-sort";
import { getImportSettings } from "./import-settings";
import { cleanWhatsappName } from "./settings-forms";

export { cleanWhatsappName };

const MAX_NAME = 100;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const NAME_USED = "Another client already uses that WhatsApp name";
export const NAME_IS_COACH = "That is one of your own WhatsApp names (Check-in import settings), so imports would never match it";

/** The client's saved WhatsApp name, or null for none (or no such client). */
export async function getWhatsappName(db: Db, clientId: string): Promise<string | null> {
  if (!UUID.test(clientId)) return null;
  const [row] = await db.select({ name: clients.whatsappName }).from(clients).where(eq(clients.id, clientId));
  return row?.name ?? null;
}

type SetResult = { ok: true; changed: boolean; named: boolean } | { ok: false; message?: string; errors?: Record<string, string> };

/**
 * Saves the name the importer matches this client's messages by; an empty name clears it. Names are compared the
 * way the importer compares them (case and spacing ignored), so no two clients can match one sender. The audit
 * row says whether a name is set, never the name.
 */
export async function setWhatsappName(db: Db, clientId: string, raw: unknown): Promise<SetResult> {
  if (!UUID.test(clientId)) return { ok: false, message: "That client no longer exists." };
  const name = cleanWhatsappName(raw);
  if (name.length > MAX_NAME) return { ok: false, errors: { whatsappName: `Use at most ${MAX_NAME} characters` } };
  const value = name === "" ? null : name;
  try {
    return await db.transaction(async (tx): Promise<SetResult> => {
      const [client] = await tx
        .select({ id: clients.id, name: clients.whatsappName })
        .from(clients)
        .where(eq(clients.id, clientId))
        .for("update");
      if (!client) return { ok: false, message: "That client no longer exists." };
      if (client.name === value) return { ok: true, changed: false, named: value !== null };
      if (value !== null) {
        // The importer drops the coach's own messages before matching a client, so such a name could never match.
        const coachNames = (await getImportSettings(tx))?.coachNames ?? [];
        if (coachNames.some((c) => sameName(c, value))) return { ok: false, errors: { whatsappName: NAME_IS_COACH } };
        const named = await tx.select({ id: clients.id, name: clients.whatsappName }).from(clients).where(isNotNull(clients.whatsappName));
        if (named.some((c) => c.id !== clientId && sameName(c.name!, value))) return { ok: false, errors: { whatsappName: NAME_USED } };
      }
      await tx.update(clients).set({ whatsappName: value, updatedAt: new Date() }).where(eq(clients.id, clientId));
      await tx.insert(auditLog).values({
        action: "client.whatsapp_name",
        entity: "client",
        entityId: clientId,
        meta: { hadName: client.name !== null, hasName: value !== null },
      });
      return { ok: true, changed: true, named: value !== null };
    });
  } catch (e) {
    // Two saves of the same name at once: the unique index stops the second.
    if (isNameConflict(e)) return { ok: false, errors: { whatsappName: NAME_USED } };
    // Driver errors can quote the name (query parameters, "Key (...)=(...)"), so none of it goes on to the logs.
    throw new Error("Could not save the WhatsApp name.");
  }
}

/** True for a unique violation of the WhatsApp-name index (drizzle may wrap the driver error). */
export function isNameConflict(e: unknown): boolean {
  type Err = { code?: string; constraint_name?: string; constraint?: string; message?: string; cause?: unknown };
  for (let err = e as Err | undefined, i = 0; err && i < 3; err = err.cause as Err | undefined, i++) {
    if (err.code === "23505" && `${err.constraint_name ?? err.constraint ?? err.message ?? ""}`.includes("clients_whatsapp_name_lower_uq"))
      return true;
  }
  return false;
}
