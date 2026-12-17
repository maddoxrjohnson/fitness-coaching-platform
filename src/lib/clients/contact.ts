import { eq } from "drizzle-orm";
import { auditLog, clients } from "../../db/schema";
import type { Db } from "../../db/types";
import { EMAIL, LIMITS, PHONE } from "../applications/validate";
import { MAX_NAME } from "./add-client";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Contact = { displayName: string; email: string | null; phone: string | null };
type Checked = { ok: true; value: Contact } | { ok: false; errors: Record<string, string> };
type SetResult = { ok: true; changed: boolean } | { ok: false; message?: string; errors?: Record<string, string> };

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** The client record's name (required), email and phone (empty is none), checked as an application's are. */
export function validateContact(raw: { displayName?: unknown; email?: unknown; phone?: unknown }): Checked {
  const displayName = text(raw.displayName).replace(/\s+/g, " ");
  const email = text(raw.email).toLowerCase();
  const phone = text(raw.phone);
  const errors: Record<string, string> = {};
  if (displayName === "") errors.displayName = "Enter the client's name";
  else if (displayName.length > MAX_NAME) errors.displayName = `Use at most ${MAX_NAME} characters`;
  if (email !== "" && (email.length > LIMITS.email || !EMAIL.test(email))) errors.email = "Enter a valid email address, or leave it empty";
  if (phone !== "" && !PHONE.test(phone)) errors.phone = "Enter a valid phone number, or leave it empty";
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { displayName, email: email || null, phone: phone || null } };
}

/** Saves the client's name, email and phone. The audit row says which changed and whether each is set, never the values. */
export async function setContact(db: Db, clientId: string, raw: { displayName?: unknown; email?: unknown; phone?: unknown }): Promise<SetResult> {
  if (!UUID.test(clientId)) return { ok: false, message: "That client no longer exists." };
  const checked = validateContact(raw);
  if (!checked.ok) return { ok: false, errors: checked.errors };
  const value = checked.value;
  return db.transaction(async (tx): Promise<SetResult> => {
    const [client] = await tx
      .select({ displayName: clients.displayName, email: clients.email, phone: clients.phone })
      .from(clients)
      .where(eq(clients.id, clientId))
      .for("update");
    if (!client) return { ok: false, message: "That client no longer exists." };
    const changed = (["displayName", "email", "phone"] as const).filter((k) => client[k] !== value[k]);
    if (changed.length === 0) return { ok: true, changed: false };
    await tx.update(clients).set({ ...value, updatedAt: new Date() }).where(eq(clients.id, clientId));
    await tx.insert(auditLog).values({
      action: "client.contact",
      entity: "client",
      entityId: clientId,
      meta: { changed, hasEmail: value.email !== null, hasPhone: value.phone !== null },
    });
    return { ok: true, changed: true };
  });
}
