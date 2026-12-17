import { drizzle } from "drizzle-orm/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import * as schema from "../../db/schema";
import { applyMigrations } from "../../db/migrate-sql";
import { PRICING } from "./pricing";
import { getPricing, savePricing } from "./pricing-store";
import { testPg } from "../../db/test-pg";
import type { Db } from "../../db/types";

describe("pricing store", () => {
  let db: ReturnType<typeof drizzle<typeof schema>>;
  beforeAll(async () => {
    const pg = testPg();
    await applyMigrations((s) => pg.exec(s));
    db = drizzle(pg, { schema });
  });

  it("falls back to the built-in prices until something is saved", async () => {
    expect(await getPricing(db)).toEqual(PRICING);
  });
  it("saves, reads back, audits the change and ignores a no-op save", async () => {
    const next = { currency: "USD", monthly: { perMonth: 175 }, upfront: { perMonth: 140, minMonths: 6 } };
    expect(await savePricing(db, next)).toBe(true);
    expect(await getPricing(db)).toEqual(next);
    expect(await savePricing(db, next)).toBe(false);
    const log = await db.select().from(schema.auditLog);
    expect(log.filter((l) => l.action === "pricing.update")).toHaveLength(1);
  });
  it("reads the rows the way postgres.js gives them back (an array, where PGlite gives { rows })", async () => {
    // Production runs on postgres.js; every other test here runs on PGlite.
    const saved = { currency: "USD", monthly: { perMonth: 190 }, upfront: { perMonth: 150, minMonths: 3 } };
    const asArray = (value: unknown) => ({ execute: async () => [{ value }] }) as unknown as Db;
    expect(await getPricing(asArray(saved))).toEqual(saved);
    expect(await getPricing(asArray(null))).toEqual(PRICING);
  });
  it("falls back when the stored row is not valid", async () => {
    await db.update(schema.siteSettings).set({ value: { monthly: { perMonth: -1 } } });
    expect(await getPricing(db)).toEqual(PRICING);
  });
});

describe("pricing store, stored currency", () => {
  it("ignores a stored currency that is not a real code", async () => {
    const pg = testPg();
    await applyMigrations((s) => pg.exec(s));
    const db = drizzle(pg, { schema });
    await db.insert(schema.siteSettings).values({ key: "pricing", value: { currency: "dollars", monthly: { perMonth: 100 }, upfront: { perMonth: 90, minMonths: 3 } } });
    expect((await getPricing(db)).currency).toBe("USD");
    expect((await getPricing(db)).monthly.perMonth).toBe(100);
  });
});
