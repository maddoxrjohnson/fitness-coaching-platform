import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as schema from "../../db/schema";
import { applyMigrations } from "../../db/migrate-sql";
import { PRICING, type Pricing } from "./pricing";
import { getPricing, savePricing } from "./pricing-store";
import { testPg } from "../../db/test-pg";
import type { Db } from "../../db/types";

const NEXT: Pricing = { currency: "USD", perMonth: { 1: 175, 3: 160, 6: 140 } };
/** A row as the editor saved it before 21 Dec 2026. */
const OLD = { currency: "USD", monthly: { perMonth: 145 }, upfront: { perMonth: 120, minMonths: 3 } };

describe("pricing store", () => {
  let db: ReturnType<typeof drizzle<typeof schema>>;
  beforeAll(async () => {
    const pg = testPg();
    await applyMigrations((s) => pg.exec(s));
    db = drizzle(pg, { schema });
  });
  beforeEach(async () => {
    await db.delete(schema.siteSettings);
    await db.delete(schema.auditLog);
  });
  const stored = async () => (await db.select().from(schema.siteSettings).where(eq(schema.siteSettings.key, "pricing")))[0]?.value;
  const store = (value: unknown) => db.insert(schema.siteSettings).values({ key: "pricing", value });

  it("falls back to the built-in prices until something is saved", async () => {
    expect(await getPricing(db)).toEqual(PRICING);
  });

  it("saves, reads back, audits the change and ignores a no-op save", async () => {
    expect(await savePricing(db, NEXT)).toBe(true);
    expect(await stored()).toEqual(NEXT);
    expect(await getPricing(db)).toEqual(NEXT);
    expect(await savePricing(db, NEXT)).toBe(false);
    const log = await db.select().from(schema.auditLog);
    expect(log.filter((l) => l.action === "pricing.update").map((l) => l.meta)).toEqual([{ before: PRICING, after: NEXT }]);
  });

  it("reads a row saved before the three terms as the decided prices, never the old ones", async () => {
    await store(OLD);
    expect(await getPricing(db)).toEqual({ currency: "USD", perMonth: { 1: 150, 3: 140, 6: 125 } });
  });

  it("keeps the old plans in the row when the new editor saves, for pages the old code still serves", async () => {
    await store(OLD);
    expect(await savePricing(db, NEXT)).toBe(true);
    expect(await stored()).toEqual({ ...OLD, ...NEXT });
    expect(await getPricing(db)).toEqual(NEXT);
  });

  it("replaces a stored value that is not an object", async () => {
    await store(["not", "prices"]);
    expect(await getPricing(db)).toEqual(PRICING);
    await savePricing(db, NEXT);
    expect(await stored()).toEqual(NEXT);
  });

  it("reads the rows the way postgres.js gives them back (an array, where PGlite gives { rows })", async () => {
    // Production runs on postgres.js; every other test here runs on PGlite.
    const asArray = (value: unknown) => ({ execute: async () => [{ value }] }) as unknown as Db;
    expect(await getPricing(asArray(NEXT))).toEqual(NEXT);
    expect(await getPricing(asArray(null))).toEqual(PRICING);
  });

  it("falls back when the stored row is not valid, and ignores a currency that is not a real code", async () => {
    await store({ currency: "USD", perMonth: { 1: 150, 3: -1, 6: 100 } });
    expect(await getPricing(db)).toEqual(PRICING);
    await db.update(schema.siteSettings).set({ value: { currency: "dollars", perMonth: { 1: 100, 3: 90, 6: 80 } } });
    expect(await getPricing(db)).toEqual({ currency: "USD", perMonth: { 1: 100, 3: 90, 6: 80 } });
  });
});
