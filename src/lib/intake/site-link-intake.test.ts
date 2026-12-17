import { drizzle } from "drizzle-orm/pglite";
import { eq, sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as schema from "../../db/schema";
import { applyMigrations } from "../../db/migrate-sql";
import { testPg } from "../../db/test-pg";
import { WAIVER } from "./waiver";

// site_link_intake (drizzle/0024_site_link_intake.sql), called directly. submit.test.ts and scripts/site-role.test.ts
// cover it through submitIntake and the webhook. Fictional people only: example.com addresses and 555 numbers.

const PAYER = { name: "Avery Test", email: "avery@example.com", phone: "(555) 555-0100", timezone: "America/Chicago" };
// 15 Nov 2026, 3:00 AM UTC: still Saturday 14 Nov in Chicago.
const AT = new Date("2026-11-15T03:00:00Z");

let db: ReturnType<typeof drizzle<typeof schema>>;

beforeAll(async () => {
  const pg = testPg();
  await applyMigrations((s) => pg.exec(s));
  db = drizzle(pg, { schema });
});

beforeEach(async () => {
  for (const t of [schema.checkouts, schema.auditLog]) await db.delete(t);
  await db.delete(schema.clients);
});

async function client(email = PAYER.email) {
  const [c] = await db.insert(schema.clients).values({ displayName: "Avery Test", email, timezone: PAYER.timezone, status: "paid" }).returning();
  return c.id;
}

async function checkout(over: Partial<typeof schema.checkouts.$inferInsert> = {}) {
  const [row] = await db.insert(schema.checkouts).values({ ...PAYER, plan: "upfront", months: 3, amountCents: 45000, currency: "USD", ...over }).returning();
  return row.id;
}

async function intake(checkoutId: string, clientId: string | null = null, checkinWeekday = 4) {
  await db.insert(schema.intakes).values({ checkoutId, clientId, formVersion: 1, answers: {}, checkinWeekday, waiverVersion: 1, waiverSha256: WAIVER.sha256, signedName: "Avery Test", signedAt: AT });
}

async function link(checkoutId: string, at = AT): Promise<boolean> {
  const { rows } = await db.execute<{ ok: boolean }>(sql`select site_link_intake(${checkoutId}::uuid, ${at.toISOString()}::timestamptz) as ok`);
  return rows[0].ok;
}

const intakeClient = async (checkoutId: string) => (await db.select().from(schema.intakes).where(eq(schema.intakes.checkoutId, checkoutId)))[0].clientId;
const scheduleRows = () => db.select().from(schema.checkinSchedules);
const audits = () => db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "schedule.set"));

describe("site_link_intake", () => {
  it("links a paid checkout's intake and seeds the first schedule from the client-local day, with its audit row", async () => {
    const c = await client();
    const co = await checkout({ status: "paid", clientId: c });
    await intake(co);
    expect(await link(co)).toBe(true);
    expect(await intakeClient(co)).toBe(c);
    expect(await scheduleRows()).toEqual([
      expect.objectContaining({ clientId: c, effectiveFrom: "2026-11-14", days: [4], mainWeekday: 4, perDay: 1, photoGapMinutes: 180, deadlineHour: 12, weekBoundary: "starts" }),
    ]);
    const [audit] = await audits();
    expect(audit).toMatchObject({ entity: "client", entityId: c });
    const after = { effectiveFrom: "2026-11-14", days: [4], mainWeekday: 4, perDay: 1, photoGapMinutes: 180, deadlineHour: 12, weekBoundary: "starts" };
    expect(audit.meta).toEqual({ effectiveFrom: "2026-11-14", before: null, after, source: "intake" });
    // A second call has nothing left to do.
    expect(await link(co)).toBe(false);
    expect(await scheduleRows()).toHaveLength(1);
    expect(await audits()).toHaveLength(1);
  });

  it("is false and changes nothing for an unknown, open or pending checkout, a paid one without a client, or one with no intake", async () => {
    expect(await link("00000000-0000-4000-8000-000000000000")).toBe(false);
    const c = await client();
    for (const status of ["open", "pending"] as const) {
      const co = await checkout({ status, clientId: c, email: `${status}@example.com` });
      await intake(co);
      expect(await link(co), status).toBe(false);
      expect(await intakeClient(co), status).toBeNull();
    }
    const noClient = await checkout({ status: "paid", email: "blake@example.com" });
    await intake(noClient);
    expect(await link(noClient)).toBe(false);
    expect(await link(await checkout({ status: "paid", clientId: c, email: "casey@example.com" }))).toBe(false);
    expect(await scheduleRows()).toHaveLength(0);
    expect(await audits()).toHaveLength(0);
  });

  it("never re-points an intake linked to another client, nor seeds from it", async () => {
    const payer = await client();
    const other = await client("blake@example.com");
    const co = await checkout({ status: "paid", clientId: payer });
    await intake(co, other);
    expect(await link(co)).toBe(false);
    expect(await intakeClient(co)).toBe(other);
    expect(await scheduleRows()).toHaveLength(0);
  });

  it("links the intake but leaves a schedule the client already has alone", async () => {
    const c = await client();
    await db.insert(schema.checkinSchedules).values({ clientId: c, effectiveFrom: "2026-10-01", days: [1, 3], mainWeekday: 1 });
    const co = await checkout({ status: "paid", clientId: c });
    await intake(co);
    expect(await link(co)).toBe(true);
    expect(await intakeClient(co)).toBe(c);
    expect(await scheduleRows()).toEqual([expect.objectContaining({ clientId: c, effectiveFrom: "2026-10-01", days: [1, 3], mainWeekday: 1 })]);
    expect(await audits()).toHaveLength(0);
  });

  it("seeds a client whose intake is already linked to them but who has no schedule yet", async () => {
    const c = await client();
    const co = await checkout({ status: "paid", clientId: c });
    await intake(co, c, 0);
    expect(await link(co, new Date("2026-11-16T12:00:00Z"))).toBe(true);
    expect(await scheduleRows()).toEqual([expect.objectContaining({ clientId: c, effectiveFrom: "2026-11-16", days: [0], mainWeekday: 0 })]);
  });
});
