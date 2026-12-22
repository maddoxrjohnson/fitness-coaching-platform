import { auditLog, clients } from "../../db/schema";
import type { Db } from "../../db/types";
import { isRealDate, isTimeZone } from "../checkins/schedule";

export const MAX_NAME = 100;

type NewClient = { displayName: string; timezone: string; startDate: string | null };
type Checked = { ok: true; value: NewClient } | { ok: false; errors: Record<string, string> };

const text = (v: unknown) => (typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "");

export function validateNewClient(raw: { displayName?: unknown; timezone?: unknown; startDate?: unknown }): Checked {
  const displayName = text(raw.displayName);
  const timezone = text(raw.timezone);
  const startDate = text(raw.startDate);
  const errors: Record<string, string> = {};
  if (displayName === "") errors.displayName = "Enter the client's name";
  else if (displayName.length > MAX_NAME) errors.displayName = `Use at most ${MAX_NAME} characters`;
  if (timezone === "" || !isTimeZone(timezone)) errors.timezone = "Pick the client's time zone";
  if (startDate !== "" && !isRealDate(startDate)) errors.startDate = "Pick a real date, or leave it empty";
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { displayName, timezone, startDate: startDate === "" ? null : startDate } };
}

/** Adds a coaching client. The audit row says a client was added, never who. */
export async function addClient(db: Db, value: NewClient): Promise<string> {
  return db.transaction(async (tx) => {
    const [c] = await tx.insert(clients).values({ ...value, status: "active" }).returning({ id: clients.id });
    await tx.insert(auditLog).values({ action: "client.add", entity: "client", entityId: c.id, meta: {} });
    return c.id;
  });
}
