import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../db/schema";
import { applyMigrations } from "../../db/migrate-sql";
import { testPg } from "../../db/test-pg";
import type { Db } from "../../db/types";
import { clientsDueForDeletion, countOldApplications, monthsBefore, purgeOldApplications, purgeOnPipelineLoad } from "./purge";

// Fictional people only: example.com addresses and 555 numbers.
const NOW = new Date("2026-11-15T15:00:00Z");
const DAY = 86_400_000;

let db: ReturnType<typeof drizzle<typeof schema>>;

beforeAll(async () => {
  const pg = testPg();
  await applyMigrations((s) => pg.exec(s));
  db = drizzle(pg, { schema });
});

beforeEach(async () => {
  vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db"); // not the demo
  for (const t of [schema.checkins, schema.payments, schema.checkouts, schema.applications, schema.auditLog]) await db.delete(t);
  await db.delete(schema.clients);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const base = { email: "casey@example.com", phone: "(555) 555-0100", timezone: "UTC", goal: "Stronger", experience: "Some", trainingDays: 3 };

async function application(name: string, createdAt: Date, clientId: string | null = null) {
  const [a] = await db
    .insert(schema.applications)
    .values({ ...base, name, createdAt, clientId, status: clientId ? "converted" : "reviewed" })
    .returning({ id: schema.applications.id });
  return a.id;
}

type ClientValues = Partial<typeof schema.clients.$inferInsert>;
async function client(displayName: string, values: ClientValues = {}) {
  const [c] = await db
    .insert(schema.clients)
    .values({ displayName, timezone: "UTC", status: "lapsed", ...values })
    .returning({ id: schema.clients.id });
  return c.id;
}

const appNames = async () => (await db.select({ name: schema.applications.name }).from(schema.applications)).map((a) => a.name).sort();
const dueNames = async (now = NOW) => (await clientsDueForDeletion(db, now)).map((c) => c.name);

describe("monthsBefore", () => {
  it("steps back calendar months, clamping to the month's last day", () => {
    expect(monthsBefore(NOW, 12).toISOString()).toBe("2025-11-15T15:00:00.000Z");
    expect(monthsBefore(new Date("2028-02-29T08:00:00Z"), 12).toISOString()).toBe("2027-02-28T08:00:00.000Z");
    expect(monthsBefore(new Date("2026-03-31T00:00:00Z"), 1).toISOString()).toBe("2026-02-28T00:00:00.000Z");
  });
});

describe("purgeOldApplications", () => {
  it("deletes unlinked applications over 12 months old, keeping exactly 12 months, younger and linked ones", async () => {
    const twelve = monthsBefore(NOW, 12);
    await application("Older Test", new Date(twelve.getTime() - DAY));
    await application("Just Over Test", new Date(twelve.getTime() - 1));
    await application("Exactly Test", twelve);
    await application("Younger Test", new Date(twelve.getTime() + DAY));
    const c = await client("Linked Client", { status: "active" });
    await application("Linked Test", new Date(twelve.getTime() - 400 * DAY), c);

    expect(await countOldApplications(db, NOW)).toBe(2);
    expect(await purgeOldApplications(db, NOW)).toBe(2);
    expect(await appNames()).toEqual(["Exactly Test", "Linked Test", "Younger Test"]);

    const audit = await db.select().from(schema.auditLog);
    expect(audit.map((a) => [a.action, a.entity, a.entityId, a.meta])).toEqual([["application.purge", "application", null, { count: 2 }]]);
    expect(JSON.stringify(audit)).not.toMatch(/Test|example\.com/);
  });

  it("keeps an old unlinked application whose email belongs to a client, at any stage", async () => {
    await application("Casey Dup", new Date(NOW.getTime() - 400 * DAY));
    await client("Casey Client", { status: "active", email: "CASEY@example.com" });
    await db.insert(schema.applications).values({ ...base, name: "Other Old", email: "other@example.com", createdAt: new Date(NOW.getTime() - 400 * DAY) });
    expect(await countOldApplications(db, NOW)).toBe(1);
    expect(await purgeOldApplications(db, NOW)).toBe(1);
    expect(await appNames()).toEqual(["Casey Dup"]);
  });

  it("writes no audit row when there is nothing to delete", async () => {
    await application("Young Test", new Date(NOW.getTime() - 30 * DAY));
    expect(await purgeOldApplications(db, NOW)).toBe(0);
    expect(await db.select().from(schema.auditLog)).toHaveLength(0);
    expect(await appNames()).toEqual(["Young Test"]);
  });

  it("leaves a young checkout under the same email alone", async () => {
    await application("Old Test", new Date(NOW.getTime() - 400 * DAY));
    const co = { name: "Old Test", email: base.email, phone: base.phone, timezone: "UTC", plan: "monthly" as const, months: 1, amountCents: 15000, currency: "USD" };
    await db.insert(schema.checkouts).values([{ ...co, status: "open", createdAt: NOW }, { ...co, status: "pending", createdAt: NOW }]);
    expect(await purgeOldApplications(db, NOW)).toBe(1);
    expect(await db.select().from(schema.checkouts)).toHaveLength(2);
  });
});

describe("purgeOnPipelineLoad", () => {
  it("purges outside the demo", async () => {
    await application("Old Test", new Date(NOW.getTime() - 400 * DAY));
    expect(await purgeOnPipelineLoad(db, NOW)).toBe(1);
    expect(await appNames()).toEqual([]);
  });

  it("never purges in the demo", async () => {
    vi.stubEnv("DATABASE_URL", "");
    await application("Old Test", new Date(NOW.getTime() - 400 * DAY));
    expect(await purgeOnPipelineLoad(db, NOW)).toBeNull();
    expect(await appNames()).toEqual(["Old Test"]);
  });

  it("logs a failure without the error text and returns null", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = { transaction: async () => Promise.reject(new TypeError("casey@example.com")) } as unknown as Db;
    expect(await purgeOnPipelineLoad(broken, NOW)).toBeNull();
    expect(log).toHaveBeenCalledOnce();
    expect(JSON.stringify(log.mock.calls)).not.toContain("example.com");
  });
});

describe("clientsDueForDeletion", () => {
  it("lists lapsed and archived clients ended more than 12 months ago, not exactly 12 months", async () => {
    const day = await client("Day Over", { coachingEndedOn: "2025-11-14" });
    await client("Exactly Twelve", { coachingEndedOn: "2025-11-15" });
    await client("Day Under", { coachingEndedOn: "2025-11-16" });
    const archived = await client("Archived Old", { status: "archived", coachingEndedOn: "2024-01-02" });
    await client("Active Old", { status: "active", paidThrough: "2023-01-01" });
    expect(await clientsDueForDeletion(db, NOW)).toEqual([
      { id: archived, name: "Archived Old", kind: "ended", date: "2024-01-02" },
      { id: day, name: "Day Over", kind: "ended", date: "2025-11-14" },
    ]);
    // A day later, exactly 12 months has passed for the next one.
    expect(await dueNames(new Date(NOW.getTime() + DAY))).toEqual(["Archived Old", "Day Over", "Exactly Twelve"]);
  });

  it("judges today in the client's zone", async () => {
    // 15 Nov 2026 03:00 UTC is still 14 Nov in Chicago, so a client who ended 13 Nov 2025 is due there but not one who
    // ended 14 Nov 2025; in UTC both are due.
    const early = new Date("2026-11-15T03:00:00Z");
    await client("Chicago Ended 13th", { timezone: "America/Chicago", coachingEndedOn: "2025-11-13" });
    await client("Chicago Ended 14th", { timezone: "America/Chicago", coachingEndedOn: "2025-11-14" });
    await client("Utc Ended 14th", { coachingEndedOn: "2025-11-14" });
    expect((await dueNames(early)).sort()).toEqual(["Chicago Ended 13th", "Utc Ended 14th"]);
  });

  it("counts from a later payment or check-in, not only the stage move", async () => {
    await client("Paid Later", { coachingEndedOn: "2024-05-01", paidThrough: "2026-01-10" });
    const checkedIn = await client("Checked In Later", { coachingEndedOn: "2024-05-01" });
    await db.insert(schema.checkins).values([
      { clientId: checkedIn, receivedAt: new Date("2024-04-01T12:00:00Z"), week: 1 },
      { clientId: checkedIn, receivedAt: new Date("2026-02-01T12:00:00Z"), week: 2 },
    ]);
    // Paid long ago and a check-in since, also long ago: due, from the check-in.
    const old = await client("Old Check-in", { coachingEndedOn: "2024-05-01", paidThrough: "2024-06-01" });
    await db.insert(schema.checkins).values({ clientId: old, receivedAt: new Date("2025-03-01T12:00:00Z"), week: 1 });
    expect(await clientsDueForDeletion(db, NOW)).toEqual([{ id: old, name: "Old Check-in", kind: "ended", date: "2025-03-01" }]);
  });

  it("takes the check-in's date in the client's zone", async () => {
    // 16 Nov 2025 02:00 UTC is 15 Nov in Chicago: exactly 12 months, so not yet due.
    const id = await client("Late Evening", { timezone: "America/Chicago" });
    await db.insert(schema.checkins).values({ clientId: id, receivedAt: new Date("2025-11-16T02:00:00Z"), week: 1 });
    expect(await dueNames(new Date("2026-11-15T18:00:00Z"))).toEqual([]);
    expect(await dueNames(new Date("2026-11-16T18:00:00Z"))).toEqual(["Late Evening"]);
  });

  it("falls back to updated_at when a client has none of the three dates", async () => {
    await client("No Dates Old", { status: "archived", updatedAt: new Date("2025-11-01T12:00:00Z") });
    await client("No Dates Recent", { status: "archived", updatedAt: new Date("2026-01-01T12:00:00Z") });
    expect(await clientsDueForDeletion(db, NOW)).toEqual([expect.objectContaining({ name: "No Dates Old", date: "2025-11-01" })]);
  });

  it("skips an ended row while the same person is coaching again on a newer row", async () => {
    await client("Back Again Old", { status: "archived", email: "back@example.com", coachingEndedOn: "2024-01-01" });
    const current = await client("Back Again", { status: "active", email: "Back@Example.com" });
    await client("Twice Ended", { status: "archived", email: "twice@example.com", coachingEndedOn: "2024-01-01" });
    await client("Twice Ended Again", { status: "lapsed", email: "twice@example.com", coachingEndedOn: "2024-06-01" });
    expect(await dueNames()).toEqual(["Twice Ended", "Twice Ended Again"]);
    await db.update(schema.clients).set({ status: "lapsed", coachingEndedOn: "2024-02-01" }).where(eq(schema.clients.id, current));
    expect(await dueNames()).toEqual(["Back Again Old", "Twice Ended", "Back Again", "Twice Ended Again"]);
  });

  it("lists applied and approved clients who never paid or checked in, added over 12 months ago", async () => {
    const old = new Date("2025-11-14T12:00:00Z");
    const never = await client("Never Started", { status: "approved", createdAt: old });
    await client("Applied Stub", { status: "applied", createdAt: new Date("2025-10-01T12:00:00Z") });
    await client("Exactly Twelve Approved", { status: "approved", createdAt: new Date("2025-11-15T12:00:00Z") });
    await client("Paid Through", { status: "approved", createdAt: old, paidThrough: "2025-12-01" });
    const paid = await client("Has Payment", { status: "approved", createdAt: old });
    await db.insert(schema.payments).values({ clientId: paid, stripeObjectId: "pi_test_1", kind: "upfront", source: "checkout", amountCents: 100, currency: "USD", paidAt: old, paidThrough: "2025-12-14" });
    const checked = await client("Has Check-in", { status: "approved", createdAt: old });
    await db.insert(schema.checkins).values({ clientId: checked, receivedAt: old, week: 1 });
    await client("Paid Stage", { status: "paid", createdAt: old });
    // A payment, check-in or paid stage is not never-started; with nothing since then they are inactive instead.
    expect(await clientsDueForDeletion(db, NOW)).toEqual([
      expect.objectContaining({ name: "Applied Stub", kind: "never_started", date: "2025-10-01" }),
      expect.objectContaining({ name: "Has Check-in", kind: "inactive", date: "2025-11-14" }),
      expect.objectContaining({ name: "Has Payment", kind: "inactive", date: "2025-11-14" }),
      { id: never, name: "Never Started", kind: "never_started", date: "2025-11-14" },
      expect.objectContaining({ name: "Paid Stage", kind: "inactive", date: "2025-11-14" }),
    ]);
  });

  it("counts a never-started row's last stage move, so a stub re-opened by hand is not listed at once", async () => {
    const stub = await client("Reopened Stub", { status: "approved", createdAt: new Date("2023-06-01T12:00:00Z") });
    const stage = (at: Date) => db.insert(schema.auditLog).values({ at, action: "client.stage", entity: "client", entityId: stub, meta: { from: "archived", to: "approved" } });
    expect(await clientsDueForDeletion(db, NOW)).toEqual([expect.objectContaining({ name: "Reopened Stub", kind: "never_started", date: "2023-06-01" })]);
    await stage(new Date(NOW.getTime() - DAY));
    expect(await clientsDueForDeletion(db, NOW)).toEqual([]);
    await db.delete(schema.auditLog);
    await stage(new Date("2025-11-01T12:00:00Z"));
    expect(await clientsDueForDeletion(db, NOW)).toEqual([expect.objectContaining({ name: "Reopened Stub", kind: "never_started", date: "2025-11-01" })]);
  });

  it("skips a never-started row while the same person is paying or coaching on another row", async () => {
    const old = new Date("2025-10-01T12:00:00Z");
    await client("Stub Of Active", { status: "approved", email: "dup@example.com", createdAt: old });
    await client("Dup Active", { status: "active", email: "DUP@example.com" });
    await client("Stub One", { status: "applied", email: "two@example.com", createdAt: old });
    await client("Stub Two", { status: "approved", email: "two@example.com", createdAt: old });
    expect(await dueNames()).toEqual(["Stub One", "Stub Two"]);
  });

  it("drops a client once they come back to active, counting the stage move as activity", async () => {
    const id = await client("Came Back", { createdAt: new Date("2023-06-01T12:00:00Z"), coachingEndedOn: "2024-01-01" });
    expect(await clientsDueForDeletion(db, NOW)).toEqual([{ id, name: "Came Back", kind: "ended", date: "2024-01-01" }]);
    // Moved back with no payment or check-in yet: the stage move's audit row keeps them off the list.
    await db.update(schema.clients).set({ status: "active", coachingEndedOn: null }).where(eq(schema.clients.id, id));
    await db.insert(schema.auditLog).values({ at: new Date(NOW.getTime() - DAY), action: "client.stage", entity: "client", entityId: id, meta: { from: "lapsed", to: "active" } });
    expect(await dueNames()).toEqual([]);
    // A move over 12 months ago does not.
    await db.update(schema.auditLog).set({ at: new Date("2025-11-01T12:00:00Z") });
    expect(await clientsDueForDeletion(db, NOW)).toEqual([{ id, name: "Came Back", kind: "inactive", date: "2025-11-01" }]);
  });

  describe("inactive", () => {
    const added = new Date("2024-01-10T12:00:00Z");
    const payment = (clientId: string, paidAt: Date, n: number) =>
      db.insert(schema.payments).values({ clientId, stripeObjectId: `pi_test_${n}`, kind: "monthly", source: "renewal", amountCents: 100, currency: "USD", paidAt, paidThrough: "2024-02-10" });

    it("lists paid, plan_in_progress and active clients with nothing for over 12 months, not exactly 12", async () => {
      const paid = await client("Paid Idle", { status: "paid", createdAt: added });
      await client("Plan Idle", { status: "plan_in_progress", createdAt: added });
      await client("Active Idle", { status: "active", createdAt: added });
      await client("Added Exactly Twelve", { status: "active", createdAt: new Date("2025-11-15T12:00:00Z") });
      await client("Added Day Over", { status: "active", createdAt: new Date("2025-11-14T12:00:00Z") });
      expect(await clientsDueForDeletion(db, NOW)).toEqual([
        expect.objectContaining({ name: "Active Idle", kind: "inactive", date: "2024-01-10" }),
        { id: paid, name: "Paid Idle", kind: "inactive", date: "2024-01-10" },
        expect.objectContaining({ name: "Plan Idle", kind: "inactive", date: "2024-01-10" }),
        expect.objectContaining({ name: "Added Day Over", kind: "inactive", date: "2025-11-14" }),
      ]);
      expect(await dueNames(new Date(NOW.getTime() + DAY))).toContain("Added Exactly Twelve");
    });

    it("counts from the latest of paid_through, the last check-in and the last payment, in the client's zone", async () => {
      await client("Paid Through Recent", { status: "active", createdAt: added, paidThrough: "2025-11-15" });
      const checked = await client("Checked In Recent", { status: "active", createdAt: added });
      await db.insert(schema.checkins).values([
        { clientId: checked, receivedAt: new Date("2024-02-01T12:00:00Z"), week: 1 },
        { clientId: checked, receivedAt: new Date("2025-11-15T12:00:00Z"), week: 2 },
      ]);
      const paidRecent = await client("Paid Recent", { status: "active", createdAt: added });
      await payment(paidRecent, new Date("2024-02-01T12:00:00Z"), 1);
      await payment(paidRecent, new Date("2025-11-15T12:00:00Z"), 2);
      // 15 Nov 2025 02:00 UTC is 14 Nov in Chicago, so this one is due.
      const chicago = await client("Paid Chicago", { status: "active", timezone: "America/Chicago", createdAt: added });
      await payment(chicago, new Date("2025-11-15T02:00:00Z"), 3);
      // Older activity of every kind: due from the latest of them.
      const old = await client("All Old", { status: "active", createdAt: added, paidThrough: "2024-03-01" });
      await db.insert(schema.checkins).values({ clientId: old, receivedAt: new Date("2024-05-01T12:00:00Z"), week: 1 });
      await payment(old, new Date("2024-04-01T12:00:00Z"), 4);
      expect(await clientsDueForDeletion(db, new Date("2026-11-15T18:00:00Z"))).toEqual([
        { id: old, name: "All Old", kind: "inactive", date: "2024-05-01" },
        { id: chicago, name: "Paid Chicago", kind: "inactive", date: "2025-11-14" },
      ]);
      expect(await dueNames(new Date("2026-11-16T18:00:00Z"))).toEqual(["All Old", "Paid Chicago", "Checked In Recent", "Paid Recent", "Paid Through Recent"]);
    });

    it("leaves out lapsed and archived clients, and never-started ones stay their own kind", async () => {
      await client("Lapsed Recent", { status: "lapsed", coachingEndedOn: "2026-06-01", createdAt: added });
      await client("Approved Stub", { status: "approved", createdAt: added });
      expect(await clientsDueForDeletion(db, NOW)).toEqual([expect.objectContaining({ name: "Approved Stub", kind: "never_started" })]);
    });

    it("covers applied and approved clients who paid or checked in, which never-started leaves out", async () => {
      const checked = await client("Approved Checked In", { status: "approved", createdAt: new Date("2023-06-01T12:00:00Z") });
      await db.insert(schema.checkins).values({ clientId: checked, receivedAt: new Date("2023-07-01T12:00:00Z"), week: 1 });
      await client("Applied Paid Through", { status: "applied", createdAt: added, paidThrough: "2024-02-01" });
      const paidRecent = await client("Approved Paid Recent", { status: "approved", createdAt: added });
      await payment(paidRecent, new Date("2026-01-01T12:00:00Z"), 5);
      expect(await clientsDueForDeletion(db, NOW)).toEqual([
        { id: checked, name: "Approved Checked In", kind: "inactive", date: "2023-07-01" },
        expect.objectContaining({ name: "Applied Paid Through", kind: "inactive", date: "2024-02-01" }),
      ]);
    });

    it("skips a row while the same person is coaching on another row, unless that row is idle too", async () => {
      await client("Old Row", { status: "active", email: "same@example.com", createdAt: added });
      const current = await client("Current Row", { status: "paid", email: "SAME@example.com" });
      await client("Idle One", { status: "active", email: "idle@example.com", createdAt: added });
      await client("Idle Two", { status: "paid", email: "Idle@example.com", createdAt: added });
      await client("Ended Elsewhere", { status: "active", email: "ended@example.com", createdAt: added });
      await client("Ended Row", { status: "archived", email: "ended@example.com", coachingEndedOn: "2026-10-01" });
      // A recent application from the same person hides the idle row; an old stub does not (and is itself hidden as
      // never-started while that row is at active).
      await client("Reapplied Idle", { status: "active", email: "again@example.com", createdAt: added });
      await client("Reapplied Stub", { status: "applied", email: "again@example.com", createdAt: new Date("2026-10-01T12:00:00Z") });
      await client("Stale Idle", { status: "active", email: "stale@example.com", createdAt: added });
      await client("Stale Stub", { status: "approved", email: "stale@example.com", createdAt: new Date("2024-06-01T12:00:00Z") });
      expect(await dueNames()).toEqual(["Ended Elsewhere", "Idle One", "Idle Two", "Stale Idle"]);
      await db.update(schema.clients).set({ status: "lapsed", coachingEndedOn: "2026-10-01" }).where(eq(schema.clients.id, current));
      expect(await dueNames()).toEqual(["Ended Elsewhere", "Idle One", "Idle Two", "Old Row", "Stale Idle"]);
    });
  });
});
