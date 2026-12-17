import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../db/schema";
import { applyMigrations } from "../../db/migrate-sql";
import { testPg } from "../../db/test-pg";
import { countOnboarding, listClients } from "../dashboard/queries";
import { selectClient } from "../dashboard/selection";
import { getClientStage, setClientStage } from "./stage";

let db: ReturnType<typeof drizzle<typeof schema>>;

beforeAll(async () => {
  const pg = testPg();
  await applyMigrations((s) => pg.exec(s));
  db = drizzle(pg, { schema });
});

beforeEach(async () => {
  await db.delete(schema.auditLog);
  await db.delete(schema.clients);
});

// Fictional clients only.
async function client(status: (typeof schema.clients.$inferInsert)["status"], displayName = "Sam Lee"): Promise<string> {
  const [c] = await db.insert(schema.clients).values({ displayName, timezone: "America/Chicago", status }).returning({ id: schema.clients.id });
  return c.id;
}

describe("setClientStage", () => {
  it("sets the stage and audits from and to without the name, leaving billing_lapsed alone", async () => {
    const id = await client("approved");
    await db.update(schema.clients).set({ billingLapsed: true }).where(eq(schema.clients.id, id));
    expect(await setClientStage(db, id, "plan_in_progress")).toEqual({ ok: true, changed: true });
    const [c] = await db.select().from(schema.clients).where(eq(schema.clients.id, id));
    expect(c).toMatchObject({ status: "plan_in_progress", billingLapsed: true });
    const audit = await db.select().from(schema.auditLog);
    expect(audit.map((a) => [a.action, a.entityId, a.meta])).toEqual([["client.stage", id, { from: "approved", to: "plan_in_progress" }]]);
    expect(JSON.stringify(audit)).not.toContain("Sam");
  });

  it("does nothing when the stage is the same", async () => {
    const id = await client("active");
    expect(await setClientStage(db, id, "active")).toEqual({ ok: true, changed: false });
    expect(await db.select().from(schema.auditLog)).toHaveLength(0);
  });

  it("refuses an unknown stage, the unused applied stage and an unknown client", async () => {
    const id = await client("active");
    expect(await setClientStage(db, id, "applied")).toMatchObject({ ok: false });
    expect(await setClientStage(db, id, "gold")).toMatchObject({ ok: false });
    expect(await setClientStage(db, "00000000-0000-4000-8000-000000000009", "paid")).toMatchObject({ ok: false });
    expect(await getClientStage(db, id)).toBe("active");
  });
});

describe("setClientStage with an expected stage", () => {
  it("changes the stage only when the client is at the expected one", async () => {
    const id = await client("active");
    expect(await setClientStage(db, id, "approved", "archived")).toMatchObject({ ok: false });
    expect(await getClientStage(db, id)).toBe("active");
    await setClientStage(db, id, "archived");
    expect(await setClientStage(db, id, "approved", "archived")).toEqual({ ok: true, changed: true });
    expect(await getClientStage(db, id)).toBe("approved");
  });
});

describe("setClientStage and coaching_ended_on", () => {
  afterEach(() => vi.useRealTimers());
  const endedOn = async (id: string) => (await db.select({ d: schema.clients.coachingEndedOn }).from(schema.clients).where(eq(schema.clients.id, id)))[0].d;
  const at = (iso: string) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(iso));
  };

  it("sets today in the client's zone on a move into lapsed or archived", async () => {
    const id = await client("active");
    // 03:00 UTC on 15 Nov is still 14 Nov in Chicago.
    at("2026-11-15T03:00:00Z");
    await setClientStage(db, id, "lapsed");
    expect(await endedOn(id)).toBe("2026-11-14");
    const other = await client("paid");
    await setClientStage(db, other, "archived");
    expect(await endedOn(other)).toBe("2026-11-14");
  });

  it("keeps the date on a move between lapsed and archived, and clears it on any other move", async () => {
    const id = await client("active");
    at("2026-03-02T18:00:00Z");
    await setClientStage(db, id, "lapsed");
    at("2026-06-10T18:00:00Z");
    await setClientStage(db, id, "archived");
    expect(await endedOn(id)).toBe("2026-03-02");
    await setClientStage(db, id, "lapsed");
    expect(await endedOn(id)).toBe("2026-03-02");
    await setClientStage(db, id, "active");
    expect(await endedOn(id)).toBeNull();
    at("2026-07-01T18:00:00Z");
    await setClientStage(db, id, "archived");
    expect(await endedOn(id)).toBe("2026-07-01");
    await setClientStage(db, id, "approved");
    expect(await endedOn(id)).toBeNull();
  });

  it("sets today when a lapsed client from before the column has no date and moves to archived", async () => {
    const id = await client("lapsed");
    at("2026-08-20T18:00:00Z");
    await setClientStage(db, id, "archived");
    expect(await endedOn(id)).toBe("2026-08-20");
  });
});

describe("selectClient", () => {
  it("shows an onboarding client asked for by id, highlighting no row, and falls back to the first row otherwise", async () => {
    const active = await client("active", "Active Test");
    const onboarding = await client("plan_in_progress", "Onboarding Test");
    const now = new Date("2026-11-14T12:00:00Z");
    const listed = await listClients(db, now);
    const off = await selectClient(db, listed, onboarding, now);
    expect(off).toMatchObject({ selectedId: null, offListStage: "plan_in_progress" });
    expect(off.detail?.id).toBe(onboarding);
    const onList = await selectClient(db, listed, active, now);
    expect(onList).toMatchObject({ selectedId: active, offListStage: null });
    for (const wanted of [null, "00000000-0000-4000-8000-000000000009", "not-an-id"]) {
      const fallback = await selectClient(db, listed, wanted, now);
      expect(fallback).toMatchObject({ selectedId: active, offListStage: null });
      expect(fallback.detail?.id).toBe(active);
    }
  });

  it("falls back to the first row for an active client that the search filtered out", async () => {
    const shown = await client("active", "Shown Test");
    const filtered = await client("lapsed", "Filtered Test");
    const now = new Date("2026-11-14T12:00:00Z");
    const listed = (await listClients(db, now)).filter((c) => c.id === shown);
    const sel = await selectClient(db, listed, filtered, now);
    expect(sel).toMatchObject({ selectedId: shown, offListStage: null });
    expect(sel.detail?.id).toBe(shown);
  });
});

describe("listClients and countOnboarding", () => {
  it("lists only active and lapsed clients, and counts approved, paid and plan in progress as onboarding", async () => {
    const active = await client("active", "Active Test");
    const lapsed = await client("lapsed", "Lapsed Test");
    for (const s of ["approved", "paid", "plan_in_progress", "archived", "applied"] as const) await client(s, `${s} Test`);
    const now = new Date("2026-11-14T12:00:00Z");
    expect((await listClients(db, now)).map((c) => c.id).sort()).toEqual([active, lapsed].sort());
    expect(await countOnboarding(db)).toBe(3);
  });
});
