import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as schema from "../../db/schema";
import { applyMigrations } from "../../db/migrate-sql";
import { testPg } from "../../db/test-pg";
import { convertApplication, linkApplication } from "./convert";
import { listClientApplications, listPipeline, saveApplicationNote, setApplicationStatus } from "./store";

// Fictional applicants only: example.com addresses and 555 numbers.
const APPLICANT = {
  name: "Avery Test",
  email: "avery@example.com",
  phone: "(555) 555-0100",
  timezone: "America/Chicago",
  goal: "Get stronger.",
  experience: "One year lifting.",
  trainingDays: 4,
  notes: null,
};

const NOW = new Date("2026-12-01T12:00:00Z");
const queries: string[] = [];
let db: ReturnType<typeof drizzle<typeof schema>>;

beforeAll(async () => {
  const pg = testPg();
  await applyMigrations((s) => pg.exec(s));
  db = drizzle(pg, { schema, logger: { logQuery: (q) => void queries.push(q) } });
});

beforeEach(async () => {
  await db.delete(schema.payments);
  await db.delete(schema.applications);
  await db.delete(schema.auditLog);
  await db.delete(schema.clients);
  queries.length = 0;
});

async function apply(values: Partial<typeof schema.applications.$inferInsert> = {}): Promise<string> {
  const [a] = await db.insert(schema.applications).values({ ...APPLICANT, ...values }).returning({ id: schema.applications.id });
  return a.id;
}

const appRow = async (id: string) => (await db.select().from(schema.applications).where(eq(schema.applications.id, id)))[0];

describe("convertApplication", () => {
  it("makes one approved client from the application's details, and audits ids only", async () => {
    const id = await apply();
    const result = await convertApplication(db, id);
    expect(result).toMatchObject({ ok: true, made: true });
    if (!result.ok) return;
    const [c] = await db.select().from(schema.clients).where(eq(schema.clients.id, result.clientId));
    expect(c).toMatchObject({ displayName: "Avery Test", email: "avery@example.com", phone: "(555) 555-0100", timezone: "America/Chicago", status: "approved" });
    expect(await appRow(id)).toMatchObject({ status: "converted", clientId: result.clientId });
    const audit = await db.select().from(schema.auditLog);
    expect(audit.map((a) => a.action)).toEqual(["application.convert"]);
    expect(JSON.stringify(audit)).not.toMatch(/Avery|avery@/);
  });

  it("locks the application row before it reads anything else", async () => {
    await convertApplication(db, await apply());
    expect(queries.find((q) => q.includes('from "applications"'))).toMatch(/for update$/);
  });

  it("takes a lock on the email after the row lock and before looking the email up", async () => {
    await convertApplication(db, await apply());
    const lock = queries.findIndex((q) => q.includes("pg_advisory_xact_lock(hashtext(lower("));
    expect(lock).toBeGreaterThan(queries.findIndex((q) => q.includes('from "applications"')));
    expect(lock).toBeLessThan(queries.findIndex((q) => q.includes('from "clients"')));
  });

  it("makes one client when two applications with one email are converted at once", async () => {
    const [a, b] = await Promise.all([convertApplication(db, await apply()), convertApplication(db, await apply({ email: "AVERY@example.com" }))]);
    expect(await db.select().from(schema.clients)).toHaveLength(1);
    expect([a, b].map((r) => (r.ok ? "made" : r.reason)).sort()).toEqual(["duplicate", "made"]);
  });

  // PGlite has one connection and runs transactions one after another, so this checks the second call sees the
  // first's result; the row lock itself is what makes it hold on a real Postgres with several connections.
  it("makes one client when two calls run at once", async () => {
    const id = await apply();
    const [a, b] = await Promise.all([convertApplication(db, id), convertApplication(db, id)]);
    expect(await db.select().from(schema.clients)).toHaveLength(1);
    expect([a, b].filter((r) => r.ok && r.made)).toHaveLength(1);
    expect(a.ok && b.ok && a.clientId === b.clientId).toBe(true);
  });

  it("returns the client of an application already converted", async () => {
    const id = await apply();
    const first = await convertApplication(db, id);
    expect(await convertApplication(db, id)).toEqual({ ok: true, clientId: first.ok ? first.clientId : "", made: false });
  });

  it("refuses declined, archived and unknown applications", async () => {
    for (const status of ["declined", "archived"] as const) {
      expect(await convertApplication(db, await apply({ status }))).toEqual({ ok: false, reason: "closed" });
    }
    expect(await convertApplication(db, "00000000-0000-4000-8000-000000000009")).toEqual({ ok: false, reason: "missing" });
    expect(await convertApplication(db, "not-an-id")).toEqual({ ok: false, reason: "missing" });
    expect(await db.select().from(schema.clients)).toHaveLength(0);
  });

  it("makes nothing when a client already has the email, ignoring case, and points to that client", async () => {
    const [c] = await db.insert(schema.clients).values({ displayName: "Avery T", email: "Avery@Example.com", timezone: "UTC", status: "active" }).returning();
    const id = await apply();
    expect(await convertApplication(db, id)).toEqual({ ok: false, reason: "duplicate", clientId: c.id });
    expect(await db.select().from(schema.clients)).toHaveLength(1);
    expect((await appRow(id)).status).toBe("new");
  });

  it("ignores an archived client with the same email", async () => {
    await db.insert(schema.clients).values({ displayName: "Avery T", email: "avery@example.com", timezone: "UTC", status: "archived" });
    expect(await convertApplication(db, await apply())).toMatchObject({ ok: true, made: true });
  });
});

describe("linkApplication", () => {
  it("links to the client with the same email and leaves the client as it is", async () => {
    const [c] = await db
      .insert(schema.clients)
      .values({ displayName: "Avery T", email: "avery@example.com", phone: null, timezone: "UTC", status: "active" })
      .returning();
    const id = await apply({ status: "reviewed" });
    expect(await linkApplication(db, id, c.id)).toEqual({ ok: true, clientId: c.id });
    expect((await listClientApplications(db, c.id)).map((a) => a.id)).toEqual([id]);
    expect(await appRow(id)).toMatchObject({ status: "converted", clientId: c.id });
    const [after] = await db.select().from(schema.clients).where(eq(schema.clients.id, c.id));
    expect(after).toEqual(c);
    const audit = await db.select().from(schema.auditLog);
    expect(audit.map((a) => [a.action, a.meta])).toEqual([["application.link", { clientId: c.id }]]);
  });

  it("refuses a client with another email, an archived client and a closed application", async () => {
    const [other] = await db.insert(schema.clients).values({ displayName: "Sam", email: "sam@example.com", timezone: "UTC", status: "active" }).returning();
    const [gone] = await db.insert(schema.clients).values({ displayName: "Avery", email: "avery@example.com", timezone: "UTC", status: "archived" }).returning();
    const id = await apply();
    expect(await linkApplication(db, id, other.id)).toEqual({ ok: false, reason: "missing" });
    expect(await linkApplication(db, id, gone.id)).toEqual({ ok: false, reason: "missing" });
    expect(await linkApplication(db, await apply({ status: "declined" }), other.id)).toEqual({ ok: false, reason: "closed" });
    expect((await appRow(id)).status).toBe("new");
  });
});

describe("application status and note", () => {
  it("declines, reopens and audits from and to, but never changes a converted application", async () => {
    const id = await apply();
    expect(await setApplicationStatus(db, id, "declined")).toBe(true);
    expect(await setApplicationStatus(db, id, "reviewed")).toBe(true);
    const audit = await db.select().from(schema.auditLog);
    expect(audit.map((a) => a.meta)).toEqual([{ from: "new", to: "declined" }, { from: "declined", to: "reviewed" }]);
    const converted = await apply({ status: "converted" });
    expect(await setApplicationStatus(db, converted, "archived")).toBe(false);
    expect((await appRow(converted)).status).toBe("converted");
  });

  it("saves a trimmed note, clears it when empty, and refuses one over 2000 characters", async () => {
    const id = await apply();
    expect(await saveApplicationNote(db, id, "  Call back Friday.\r\n")).toEqual({ ok: true, changed: true });
    expect((await appRow(id)).coachNote).toBe("Call back Friday.");
    expect(await saveApplicationNote(db, id, "Call back Friday.")).toEqual({ ok: true, changed: false });
    expect(await saveApplicationNote(db, id, "x".repeat(2000))).toEqual({ ok: true, changed: true });
    expect(await saveApplicationNote(db, id, "x".repeat(2001))).toMatchObject({ ok: false });
    expect(await saveApplicationNote(db, id, "   ")).toEqual({ ok: true, changed: true });
    expect((await appRow(id)).coachNote).toBeNull();
    expect(JSON.stringify(await db.select().from(schema.auditLog))).not.toContain("Friday");
  });

  it("refuses a note over 2000 characters in the database too", async () => {
    await expect(apply({ coachNote: "x".repeat(2001) })).rejects.toThrow();
  });
});

describe("listPipeline", () => {
  it("puts new and reviewed applications in Applied, declined and archived in Closed, and leaves converted out", async () => {
    const fresh = await apply();
    const seen = await apply({ status: "reviewed" });
    const declined = await apply({ status: "declined" });
    const archived = await apply({ status: "archived" });
    await apply({ status: "converted" });
    const [c] = await db.insert(schema.clients).values({ displayName: "Avery", timezone: "UTC", status: "paid" }).returning();
    const [old] = await db.insert(schema.clients).values({ displayName: "Old", timezone: "UTC", status: "applied" }).returning();
    const p = await listPipeline(db, NOW);
    expect(p.applied.map((a) => a.id)).toEqual([fresh, seen]);
    expect(p.closedApplications.map((a) => a.id).sort()).toEqual([declined, archived].sort());
    expect(p.clients).toEqual([
      { id: c.id, name: "Avery", startDate: null, status: "paid", paidThrough: null, plan: null },
      { id: old.id, name: "Old", startDate: null, status: "applied", paidThrough: null, plan: null },
    ]);
    expect(p.paymentsRecordedUpTo).toBeNull();
  });

  it("shows each client's latest payment's plan, and the latest recorded-at over sign-up payments", async () => {
    const [a] = await db.insert(schema.clients).values({ displayName: "Avery", timezone: "UTC", status: "paid" }).returning();
    const [b] = await db.insert(schema.clients).values({ displayName: "Blake", timezone: "UTC", status: "active" }).returning();
    const pay = (clientId: string, id: string, kind: "monthly" | "upfront", paidAt: string, recordedAt = paidAt) =>
      db.insert(schema.payments).values({
        clientId,
        stripeObjectId: id,
        kind,
        amountCents: 15000,
        currency: "USD",
        paidAt: new Date(paidAt),
        recordedAt: new Date(recordedAt),
        paidThrough: "2027-01-01",
      });
    await pay(a.id, "in_a1", "monthly", "2026-09-01T10:00:00Z");
    await pay(a.id, "pi_a2", "upfront", "2026-11-01T10:00:00Z");
    // Paid earlier than Blake's upfront block but recorded last (a late event): not the plan shown, still the latest recorded.
    await pay(b.id, "pi_b1", "upfront", "2026-10-20T10:00:00Z");
    await pay(b.id, "in_b2", "monthly", "2026-10-01T10:00:00Z", "2026-11-14T08:00:00.250Z");
    const p = await listPipeline(db, NOW);
    expect(p.clients.map((c) => [c.name, c.plan])).toEqual([
      ["Avery", "upfront"],
      ["Blake", "upfront"],
    ]);
    expect(p.paymentsRecordedUpTo).toEqual(new Date("2026-11-14T08:00:00.250Z"));
    // A renewal recorded later never moves the seen mark: the notice counts sign-ups only.
    await db.insert(schema.payments).values({
      clientId: a.id,
      stripeObjectId: "in_a3",
      kind: "monthly",
      amountCents: 15000,
      currency: "USD",
      paidAt: new Date("2026-11-15T10:00:00Z"),
      recordedAt: new Date("2026-11-15T10:00:00Z"),
      paidThrough: "2027-01-01",
      source: "renewal",
    });
    const after = await listPipeline(db, NOW);
    expect(after.clients.find((c) => c.name === "Avery")?.plan).toBe("monthly");
    expect(after.paymentsRecordedUpTo).toEqual(new Date("2026-11-14T08:00:00.250Z"));
  });

  it("shows a running subscription's plan over a newer one-off linked from Stripe, as the Billing panel does", async () => {
    const client = async (name: string) =>
      (await db.insert(schema.clients).values({ displayName: name, timezone: "UTC", status: "active", paidThrough: "2027-01-01" }).returning())[0];
    const [a, b, c] = [await client("Avery"), await client("Blake"), await client("Casey")];
    const pay = (
      clientId: string,
      id: string,
      kind: "monthly" | "upfront",
      paidAt: string,
      source: "checkout" | "renewal" | "linked",
      sub: string | null = null,
    ) =>
      db.insert(schema.payments).values({
        clientId,
        stripeObjectId: id,
        kind,
        amountCents: 15000,
        currency: "USD",
        stripeSubscriptionId: sub,
        paidAt: new Date(paidAt),
        recordedAt: new Date(paidAt),
        paidThrough: "2027-01-01",
        source,
      });
    const sub = (id: string, clientId: string, status: "active" | "ended") =>
      db.insert(schema.subscriptions).values({ stripeSubscriptionId: id, clientId, status, endsOn: status === "ended" ? "2026-10-15" : null, eventAt: NOW });
    // Avery: a running subscription, then a newer linked one-off: still monthly.
    await pay(a.id, "in_a1", "monthly", "2026-09-01T10:00:00Z", "checkout", "sub_a");
    await sub("sub_a", a.id, "active");
    await pay(a.id, "pi_a2", "upfront", "2026-11-01T10:00:00Z", "linked");
    // Blake: the subscription ended, then a linked one-off: upfront.
    await pay(b.id, "in_b1", "monthly", "2026-08-01T10:00:00Z", "linked", "sub_b");
    await sub("sub_b", b.id, "ended");
    await pay(b.id, "pi_b2", "upfront", "2026-11-01T10:00:00Z", "linked");
    // Casey: an upfront checkout on the site after a running subscription: upfront.
    await pay(c.id, "in_c1", "monthly", "2026-09-01T10:00:00Z", "checkout", "sub_c");
    await sub("sub_c", c.id, "active");
    await pay(c.id, "pi_c2", "upfront", "2026-11-02T10:00:00Z", "checkout");
    const p = await listPipeline(db, NOW);
    expect(p.clients.map((x) => [x.name, x.plan])).toEqual([
      ["Avery", "monthly"],
      ["Blake", "upfront"],
      ["Casey", "upfront"],
    ]);
    // The seen mark still counts every client's checkout payments, whatever plan is shown.
    expect(p.paymentsRecordedUpTo).toEqual(new Date("2026-11-02T10:00:00Z"));
  });

  it("has no recorded-at when the only payments are renewals", async () => {
    const [a] = await db.insert(schema.clients).values({ displayName: "Avery", timezone: "UTC", status: "active" }).returning();
    await db.insert(schema.payments).values({
      clientId: a.id,
      stripeObjectId: "in_r1",
      kind: "monthly",
      amountCents: 15000,
      currency: "USD",
      paidAt: new Date("2026-11-15T10:00:00Z"),
      recordedAt: new Date("2026-11-15T10:00:00Z"),
      paidThrough: "2027-01-01",
      source: "renewal",
    });
    expect((await listPipeline(db, NOW)).paymentsRecordedUpTo).toBeNull();
  });
});
