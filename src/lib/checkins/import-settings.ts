import { eq } from "drizzle-orm";
import { auditLog, siteSettings } from "../../db/schema";
import type { Db } from "../../db/types";

/** How to read the coach's chat exports: the phone's zone and date order, and the names the coach appears under. */
export type ImportSettings = {
  /** IANA zone the coach's phone is set to; export times are wall times in it. */
  phoneTimeZone: string;
  dateOrder: "MDY" | "DMY";
  /** The coach's own WhatsApp names; their messages are never a client's. */
  coachNames: string[];
};

const KEY = "checkin_import";
const MAX_COACH_NAMES = 5;
const MAX_NAME = 80;

function validZone(z: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: z });
    return true;
  } catch {
    return false;
  }
}

export function validateImportSettings(
  raw: unknown,
): { ok: true; value: ImportSettings } | { ok: false; errors: Record<string, string> } {
  const r = (raw ?? {}) as { phoneTimeZone?: unknown; dateOrder?: unknown; coachNames?: unknown };
  const errors: Record<string, string> = {};
  const phoneTimeZone = typeof r.phoneTimeZone === "string" ? r.phoneTimeZone.trim() : "";
  if (phoneTimeZone === "" || !validZone(phoneTimeZone)) errors.phoneTimeZone = "Pick the phone's time zone";
  const dateOrder = r.dateOrder;
  if (dateOrder !== "MDY" && dateOrder !== "DMY") errors.dateOrder = "Pick month-first or day-first dates";
  const names = Array.isArray(r.coachNames) ? r.coachNames.map((n) => (typeof n === "string" ? n.trim() : "")) : [];
  if (names.length === 0 || names.length > MAX_COACH_NAMES) errors.coachNames = `Give 1 to ${MAX_COACH_NAMES} WhatsApp names`;
  else if (names.some((n) => n === "" || n.length > MAX_NAME)) errors.coachNames = `Each name needs 1 to ${MAX_NAME} characters`;
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { phoneTimeZone, dateOrder: dateOrder as ImportSettings["dateOrder"], coachNames: names } };
}

/** The saved import settings, or null when none are saved or the saved row is not valid. */
export async function getImportSettings(db: Db): Promise<ImportSettings | null> {
  const [row] = await db.select().from(siteSettings).where(eq(siteSettings.key, KEY));
  if (!row) return null;
  const checked = validateImportSettings(row.value);
  return checked.ok ? checked.value : null;
}

/** Validates and saves the import settings. The audit row leaves the names out. */
export async function setImportSettings(
  db: Db,
  raw: unknown,
): Promise<{ ok: true } | { ok: false; errors: Record<string, string> }> {
  const checked = validateImportSettings(raw);
  if (!checked.ok) return checked;
  const value = checked.value;
  try {
    await saveSettings(db, value);
  } catch {
    // Driver errors can quote the query parameters, which hold the coach's names, so none of it goes on to the logs.
    throw new Error("Could not save the import settings.");
  }
  return { ok: true };
}

async function saveSettings(db: Db, value: ImportSettings): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .insert(siteSettings)
      .values({ key: KEY, value })
      .onConflictDoUpdate({ target: siteSettings.key, set: { value, updatedAt: new Date() } });
    await tx.insert(auditLog).values({
      action: "checkin_import.settings",
      entity: "site",
      meta: { phoneTimeZone: value.phoneTimeZone, dateOrder: value.dateOrder, coachNameCount: value.coachNames.length },
    });
  });
}
