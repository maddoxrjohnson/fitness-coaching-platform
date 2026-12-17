import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as schema from "../../db/schema";
import { applyMigrations } from "../../db/migrate-sql";
import { testPg } from "../../db/test-pg";
import { countNewPayments, markPipelineSeen } from "./payment-notice";

const NOW = new Date("2026-11-15T12:00:00Z");
const at = (iso: string) => new Date(iso);

let db: ReturnType<typeof drizzle<typeof schema>>;
let clientId: string;
let n = 0;

beforeAll(async () => {
  const pg = testPg();
  await applyMigrations((s) => pg.exec(s));
  db = drizzle(pg, { schema });
});

beforeEach(async () => {
  await db.delete(schema.payments);
  await db.delete(schema.clients);
  await db.delete(schema.siteSettings);
  // A fictional client.
  const [c] = await db.insert(schema.clients).values({ displayName: "Avery Test", timezone: "UTC", status: "paid" }).returning();
  clientId = c.id;
});

async function pay(recordedAt: Date, paidAt = recordedAt, source: "checkout" | "renewal" = "checkout") {
  n += 1;
  await db.insert(schema.payments).values({
    clientId,
    stripeObjectId: `pi_test_${n}`,
    kind: "upfront",
    amountCents: 37500,
    currency: "USD",
    paidAt,
    recordedAt,
    paidThrough: "2027-02-15",
    source,
  });
}

const seenValue = async () =>
  (await db.select().from(schema.siteSettings).where(eq(schema.siteSettings.key, "pipeline_seen_at")))[0]?.value ?? null;

describe("the new payments notice", () => {
  it("counts every payment when the Pipeline was never seen", async () => {
    await pay(at("2026-11-14T10:00:00Z"));
    await pay(at("2026-11-15T10:00:00Z"));
    expect(await countNewPayments(db)).toBe(2);
  });

  it("counts only payments recorded after the seen mark, by recorded-at rather than paid-at", async () => {
    await pay(at("2026-11-14T10:00:00Z"));
    await pay(at("2026-11-15T10:00:00.123Z"));
    expect(await markPipelineSeen(db, "2026-11-15T10:00:00.123Z", NOW)).toBe(true);
    expect(await countNewPayments(db)).toBe(0);
    // A late event: paid before the mark, but recorded after it, so it is still new.
    await pay(at("2026-11-15T11:00:00Z"), at("2026-11-13T09:00:00Z"));
    expect(await countNewPayments(db)).toBe(1);
  });

  it("counts sign-ups only, not renewals", async () => {
    await pay(at("2026-11-14T10:00:00Z"));
    await pay(at("2026-11-15T10:00:00Z"), undefined, "renewal");
    expect(await countNewPayments(db)).toBe(1);
    expect(await markPipelineSeen(db, "2026-11-14T10:00:00.000Z", NOW)).toBe(true);
    expect(await countNewPayments(db)).toBe(0);
  });

  it("only moves the mark forward", async () => {
    expect(await markPipelineSeen(db, "2026-11-15T10:00:00.000Z", NOW)).toBe(true);
    // Older or the same: nothing moves, and false tells the caller not to refresh the layout.
    expect(await markPipelineSeen(db, "2026-11-14T10:00:00.000Z", NOW)).toBe(false);
    expect(await markPipelineSeen(db, "2026-11-15T10:00:00.000Z", NOW)).toBe(false);
    expect(await seenValue()).toBe("2026-11-15T10:00:00.000Z");
    expect(await markPipelineSeen(db, "2026-11-15T11:00:00.000Z", NOW)).toBe(true);
    expect(await seenValue()).toBe("2026-11-15T11:00:00.000Z");
  });

  it("clamps a time later than now to now", async () => {
    await markPipelineSeen(db, "2030-01-01T00:00:00.000Z", NOW);
    expect(await seenValue()).toBe(NOW.toISOString());
    await pay(at("2026-11-15T12:00:01Z"));
    expect(await countNewPayments(db)).toBe(1);
  });

  it("refuses anything that is not an ISO time, and changes nothing", async () => {
    for (const bad of [undefined, 42, "", "yesterday", "2026-11-15", "2026-13-45T99:00:00Z", "2026-11-15T10:00:00+01:00"]) {
      expect(await markPipelineSeen(db, bad, NOW)).toBe(false);
    }
    expect(await seenValue()).toBeNull();
  });
});
