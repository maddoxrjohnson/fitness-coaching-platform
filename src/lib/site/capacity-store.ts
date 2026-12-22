import { eq, sql } from "drizzle-orm";
import { auditLog, siteSettings } from "../../db/schema";
import { type Db, rowsOf } from "../../db/types";
import type { CapacityStatus } from "./capacity";

const KEY = "capacity";

/**
 * Whether the coach's spots are full, through site_capacity (drizzle/0033_offer_spot.sql), which tells the public site's
 * role that and nothing else. Throws when it cannot be read: the checkout action then refuses (fails closed), and the
 * pricing section shows its normal view.
 */
export async function readSiteFull(db: Db): Promise<boolean> {
  const res = await db.execute(sql`select site_capacity() as value`);
  const [row] = rowsOf<{ value: { full?: unknown } | null }>(res);
  return row?.value?.full === true;
}

/** The saved max clients, or null for no limit (none saved, or a value site_capacity would not count). Coach only. */
export async function getMaxClients(db: Db): Promise<number | null> {
  const [row] = await db.select({ value: siteSettings.value }).from(siteSettings).where(eq(siteSettings.key, KEY));
  const n = (row?.value as { maxClients?: unknown } | undefined)?.maxClients;
  return typeof n === "number" && Number.isInteger(n) && n >= 1 ? n : null;
}

/** Saves the max clients (null for no limit) with an audit row of the old and new values. Returns false when nothing changed. */
export async function saveMaxClients(db: Db, next: number | null): Promise<boolean> {
  return db.transaction(async (tx) => {
    const before = await getMaxClients(tx);
    if (before === next) return false;
    const value = { maxClients: next };
    await tx
      .insert(siteSettings)
      .values({ key: KEY, value })
      .onConflictDoUpdate({ target: siteSettings.key, set: { value, updatedAt: new Date() } });
    await tx.insert(auditLog).values({ action: "capacity.update", entity: "site", meta: { before, after: next } });
    return true;
  });
}

/**
 * The counts behind site_capacity (drizzle/0033_offer_spot.sql), for the coach's Questions page, worked out the same way
 * (keep the two in step), and what the site shows from site_capacity itself.
 */
export async function capacityStatus(db: Db): Promise<CapacityStatus> {
  const res = await db.execute(sql`
    select
      (select count(*) from clients where status in ('paid', 'plan_in_progress', 'active'))::integer
      + (select count(distinct lower(c.email)) from checkouts c
          where c.status = 'pending' and not exists (
            select 1 from clients k where k.status in ('paid', 'plan_in_progress', 'active') and lower(k.email) = lower(c.email)))::integer as taken,
      (select count(*) from checkouts
        where status = 'waitlist' and (offered_at > now() - interval '14 days' or stripe_session_id is not null))::integer as offered,
      (select count(*) from checkouts c
        where c.status = 'waitlist' and c.stripe_session_id is null and (c.offered_at is null or c.offered_at <= now() - interval '14 days')
          and exists (select 1 from intakes i where i.checkout_id = c.id))::integer as waiting`);
  const [row] = rowsOf<{ taken: number; offered: number; waiting: number }>(res);
  const full = await readSiteFull(db).catch(() => null);
  return { max: await getMaxClients(db), taken: Number(row.taken), offered: Number(row.offered), waiting: Number(row.waiting), full };
}
