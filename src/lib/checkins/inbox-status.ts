/** The check-in importer's saved status: the outcome of its last pass (see drive-inbox.ts). Kept apart so the dashboard can read it without loading the importer. */
import { eq } from "drizzle-orm";
import { siteSettings } from "../../db/schema";
import type { Db } from "../../db/types";

export type InboxState = "ok" | "signin_expired" | "not_set_up" | "error";

export type InboxStatus = {
  state: InboxState;
  /** ISO time of this pass. */
  checkedAt: string;
  /** ISO time of the last pass that read the inbox without a problem. */
  lastOkAt: string | null;
  message: string | null;
  /** Zips imported and moved to Done in this pass. */
  imported: number;
  /** Zips still in the inbox after this pass (did not import, waiting to retry, or a problem). */
  waiting: number;
  /** Why waiting zips did not import, without file or sender names (e.g. "Set the phone time zone ... first"). */
  reasons: string[];
  /** Files in the inbox that are not zips; they are left alone. */
  otherFiles: number;
  /** Done zips put in the trash in this pass. */
  purged: number;
  /** The pass ended before trying every zip (asked to stop, or another pass took over). */
  stoppedEarly: boolean;
  /** Per Drive file id still in the inbox: thrown errors in a row (download, checksum, move), for the retry wait. */
  retries: Record<string, { count: number; lastAt: string; problem: string }>;
};

export const STATUS_KEY = "checkin_inbox_status";

export async function getInboxStatus(db: Db): Promise<InboxStatus | null> {
  const [row] = await db.select().from(siteSettings).where(eq(siteSettings.key, STATUS_KEY));
  if (!row) return null;
  const v = row.value as Partial<InboxStatus>;
  return { ...v, stoppedEarly: v.stoppedEarly === true, reasons: Array.isArray(v.reasons) ? v.reasons : [], retries: v.retries && typeof v.retries === "object" ? v.retries : {} } as InboxStatus;
}
