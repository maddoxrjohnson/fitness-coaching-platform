import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as schema from "../../db/schema";
import { applyMigrations } from "../../db/migrate-sql";
import { testPg } from "../../db/test-pg";
import { capacityLine, validateMaxClients } from "../site/capacity";
import { capacityStatus, getMaxClients, saveMaxClients } from "../site/capacity-store";
import { hashIntakeToken } from "../intake/token";
import { WAIVER } from "../intake/waiver";
import { PAYING, offerSpot } from "./offer";
import { countNewWaitlistEntries, countWaitlistPurge, deleteWaitlistEntries, deleteWaitlistEntry, listUnfinished, listWaitlist, markWaitlistSeen } from "./waitlist";

// Fictional people only: example.com addresses and 555 numbers.
const DAY = 86_400_000;
let db: ReturnType<typeof drizzle<typeof schema>>;

beforeAll(async () => {
  const pg = testPg();
  await applyMigrations((s) => pg.exec(s));
  db = drizzle(pg, { schema });
});

beforeEach(async () => {
  for (const t of [schema.checkouts, schema.auditLog, schema.siteSettings]) await db.delete(t);
  await db.delete(schema.clients);
});

/** A waitlist entry joined `daysAgo` days ago, with its intake unless `intake` is false. */
async function entry(name: string, daysAgo: number, o: { intake?: boolean; offeredDaysAgo?: number } = {}) {
  const at = new Date(Date.now() - daysAgo * DAY);
  const [row] = await db
    .insert(schema.checkouts)
    .values({
      name,
      email: `${name.split(" ")[0].toLowerCase()}@example.com`,
      phone: "(555) 555-0100",
      timezone: "UTC",
      plan: "upfront",
      months: 3,
      amountCents: 37500,
      currency: "USD",
      status: "waitlist",
      intakeNeeded: true,
      waitlistedAt: at,
      offeredAt: o.offeredDaysAgo === undefined ? null : new Date(Date.now() - o.offeredDaysAgo * DAY),
    })
    .returning({ id: schema.checkouts.id });
  if (o.intake !== false) {
    await db.insert(schema.intakes).values({
      checkoutId: row.id,
      formVersion: 1,
      answers: { goal: "Build muscle", checkinDay: "2" },
      checkinWeekday: 2,
      waiverVersion: WAIVER.version,
      waiverSha256: WAIVER.sha256,
      signedName: name,
      signedAt: at,
      submittedAt: at,
    });
  }
  return row.id;
}

describe("validateMaxClients", () => {
  it("takes a whole number from 1 to 200, or empty for no limit", () => {
    expect(validateMaxClients(" 12 ")).toEqual({ ok: true, value: 12 });
    expect(validateMaxClients("")).toEqual({ ok: true, value: null });
    expect(validateMaxClients(null)).toEqual({ ok: true, value: null });
    for (const bad of ["0", "201", "1.5", "-3", "ten", "1e2"]) expect(validateMaxClients(bad).ok, bad).toBe(false);
  });
});

describe("capacityLine", () => {
  it("reads as the Questions page shows it", () => {
    expect(capacityLine({ max: 6, taken: 5, offered: 1, waiting: 3, full: true })).toBe("Spots: 5 of 6 taken, 1 offered, 3 waiting. New sign-ups join the waitlist.");
    expect(capacityLine({ max: 6, taken: 2, offered: 0, waiting: 0, full: false })).toBe("Spots: 2 of 6 taken, 0 offered, 0 waiting. New sign-ups can pay.");
    expect(capacityLine({ max: null, taken: 4, offered: 0, waiting: 1, full: false })).toBe("Spots: 4 taken, 0 offered, 1 waiting. No limit set.");
    expect(capacityLine({ max: 6, taken: 6, offered: 0, waiting: 2, full: true })).toBe("Spots: 6 of 6 taken, 0 offered, 2 waiting. New sign-ups join the waitlist.");
    expect(capacityLine({ max: 6, taken: 5, offered: 0, waiting: 0, full: null })).toBe("Spots: 5 of 6 taken, 0 offered, 0 waiting. Could not check whether new sign-ups can pay.");
    expect(capacityLine({ max: 1, taken: 12, offered: 0, waiting: 0, full: true })).toBe("Spots: 12 taken, 11 over the max of 1, 0 offered, 0 waiting. New sign-ups join the waitlist.");
  });
});

describe("the max clients setting", () => {
  it("saves with an audit row of the old and new values, and says when nothing changed", async () => {
    expect(await getMaxClients(db)).toBeNull();
    expect(await saveMaxClients(db, 6)).toBe(true);
    expect(await saveMaxClients(db, 6)).toBe(false);
    expect(await saveMaxClients(db, null)).toBe(true);
    expect(await getMaxClients(db)).toBeNull();
    const audits = await db.select({ action: schema.auditLog.action, meta: schema.auditLog.meta }).from(schema.auditLog);
    expect(audits).toEqual([
      { action: "capacity.update", meta: { before: null, after: 6 } },
      { action: "capacity.update", meta: { before: 6, after: null } },
    ]);
  });
});

describe("capacityStatus", () => {
  it("counts as site_capacity does: clients and settling payers taken, live offers, and the queue", async () => {
    await saveMaxClients(db, 3);
    await db.insert(schema.clients).values([
      { displayName: "A Test", email: "a@example.com", timezone: "UTC", status: "active" },
      { displayName: "B Test", email: "b@example.com", timezone: "UTC", status: "lapsed" },
    ]);
    const pending = { name: "P", phone: "555", timezone: "UTC", plan: "monthly" as const, months: 1, amountCents: 100, currency: "USD", status: "pending" as const };
    await db.insert(schema.checkouts).values([
      { ...pending, email: "A@example.com" },
      { ...pending, email: "new@example.com" },
    ]);
    await entry("Offered Test", 5, { offeredDaysAgo: 1 });
    await entry("Expired Test", 20, { offeredDaysAgo: 15 });
    await entry("Queued Test", 2);
    await entry("Unstarted Test", 0, { intake: false });
    expect(await capacityStatus(db)).toEqual({ max: 3, taken: 2, offered: 1, waiting: 2, full: true });
  });
});

describe("the waitlist on the Questions page", () => {
  it("lists entries with their intake in the order they joined, with their state, and counts the never-offered ones", async () => {
    const queued = await entry("Queued Test", 2);
    const offered = await entry("Offered Test", 5, { offeredDaysAgo: 1 });
    const expired = await entry("Expired Test", 20, { offeredDaysAgo: 15 });
    await entry("Unstarted Test", 0, { intake: false });
    const list = await listWaitlist(db, new Date());
    expect(list.map((e) => [e.id, e.state])).toEqual([
      [expired, "expired"],
      [offered, "offered"],
      [queued, "waiting"],
    ]);
    expect(list[1].offerEnds?.getTime()).toBeGreaterThan(Date.now());
    expect(list[2].intake.answers.find((a) => a.id === "goal")?.answer).toBe("Build muscle");
    expect(list[2].intake.waiver.problem).toBeNull();
    expect(await countNewWaitlistEntries(db)).toBe(3);
  });

  it("lists people who never sent the intake apart from the queue, newest first, with no one else", async () => {
    await entry("Queued Test", 2);
    await entry("Offered Test", 5, { offeredDaysAgo: 1 });
    const earlier = await entry("Earlier Test", 0.5, { intake: false });
    const later = await entry("Later Test", 0.1, { intake: false });
    // A normal checkout with no intake yet was never on the waitlist.
    await db
      .insert(schema.checkouts)
      .values({ name: "Open Test", email: "open@example.com", phone: "555", timezone: "UTC", plan: "monthly", months: 1, amountCents: 100, currency: "USD", status: "open" });
    const list = await listUnfinished(db);
    expect(list.map((e) => e.id)).toEqual([later, earlier]);
    expect(list[0]).toMatchObject({ name: "Later Test", email: "later@example.com", phone: "(555) 555-0100", months: 3 });
    expect((await listWaitlist(db, new Date())).map((e) => e.name)).toEqual(["Offered Test", "Queued Test"]);
  });

  it("leaves out of the unfinished list anyone who has paid, or is paying, since a spot opened", async () => {
    await entry("Client Test", 0.2, { intake: false });
    await entry("Settling Test", 0.2, { intake: false });
    await entry("Lapsed Test", 0.2, { intake: false });
    await db.insert(schema.clients).values([
      { displayName: "Client Test", email: "Client@example.com", timezone: "UTC", status: "paid" },
      { displayName: "Lapsed Test", email: "lapsed@example.com", timezone: "UTC", status: "lapsed" },
    ]);
    const paying = { phone: "555", timezone: "UTC", plan: "monthly" as const, months: 1, amountCents: 100, currency: "USD", status: "pending" as const };
    await db.insert(schema.checkouts).values([
      { ...paying, name: "Settling Test", email: "Settling@example.com" },
      // Through an offer: on the waitlist once, paying now.
      { ...paying, name: "Offer Test", email: "offer@example.com", waitlistedAt: new Date() },
    ]);
    expect((await listUnfinished(db)).map((e) => e.name)).toEqual(["Lapsed Test"]);
  });

  it("marks new entries seen up to the newest one the page showed, so a later one stays new, with an audit count", async () => {
    await entry("Older Test", 3);
    await entry("Shown Test", 2);
    const [shown] = (await listWaitlist(db, new Date())).slice(-1);
    await entry("Later Test", 1);
    // An intake of a checkout not on the waitlist is never touched.
    const [paid] = await db
      .insert(schema.checkouts)
      .values({ name: "Paid Test", email: "paid@example.com", phone: "555", timezone: "UTC", plan: "monthly", months: 1, amountCents: 100, currency: "USD", status: "paid" })
      .returning({ id: schema.checkouts.id });
    await db.insert(schema.intakes).values({ checkoutId: paid.id, formVersion: 1, answers: {}, checkinWeekday: 1, waiverVersion: 1, waiverSha256: "x", signedName: "Paid Test", signedAt: new Date(0), submittedAt: new Date(0) });
    expect(await markWaitlistSeen(db, "not a time", new Date())).toBe(0);
    expect(await markWaitlistSeen(db, shown.intake.submittedAt.toISOString(), new Date())).toBe(2);
    expect((await listWaitlist(db, new Date())).map((e) => [e.name, e.intake.seenAt === null])).toEqual([
      ["Older Test", false],
      ["Shown Test", false],
      ["Later Test", true],
    ]);
    expect(await countNewWaitlistEntries(db)).toBe(1);
    expect((await db.select().from(schema.intakes)).find((i) => i.checkoutId === paid.id)?.seenAt).toBeNull();
    expect(await db.select({ action: schema.auditLog.action, meta: schema.auditLog.meta }).from(schema.auditLog)).toEqual([{ action: "waitlist.seen", meta: { count: 2 } }]);
  });

  it("marks entries seen together with the audit row, or not at all", async () => {
    await entry("Queued Test", 1);
    const [shown] = await listWaitlist(db, new Date());
    const upTo = shown.intake.submittedAt.toISOString();
    await db.execute(sql`create function no_audit() returns trigger language plpgsql as $$ begin raise exception 'audit refused'; end $$`);
    await db.execute(sql`create trigger no_audit before insert on audit_log for each row execute function no_audit()`);
    await expect(markWaitlistSeen(db, upTo, new Date())).rejects.toThrow();
    await db.execute(sql`drop function no_audit() cascade`);
    expect(await countNewWaitlistEntries(db)).toBe(1);
    expect(await markWaitlistSeen(db, upTo, new Date())).toBe(1);
    expect(await countNewWaitlistEntries(db)).toBe(0);
  });

  it("deletes an entry whose name nobody can type with the word delete", async () => {
    const id = await entry("\u200b", 2);
    for (const typed of ["", " ", "x"]) expect(await deleteWaitlistEntry(db, id, typed)).toMatchObject({ ok: false });
    expect(await deleteWaitlistEntry(db, id, " Delete ")).toEqual({ ok: true });
    expect(await db.select().from(schema.checkouts)).toEqual([]);
  });

  it("deletes an entry and its intake once the name is typed, with an audit row holding the id only", async () => {
    const id = await entry("Queued Test", 2);
    expect(await deleteWaitlistEntry(db, id, "Someone Else")).toEqual({ ok: false, message: expect.stringMatching(/^Type the name/) });
    expect(await deleteWaitlistEntry(db, id, " queued  test ")).toEqual({ ok: true });
    expect(await db.select().from(schema.checkouts)).toEqual([]);
    expect(await db.select().from(schema.intakes)).toEqual([]);
    expect(await db.select({ action: schema.auditLog.action, entityId: schema.auditLog.entityId, meta: schema.auditLog.meta }).from(schema.auditLog)).toEqual([
      { action: "waitlist.delete", entityId: id, meta: null },
    ]);
    expect(await deleteWaitlistEntry(db, id, "Queued Test")).toEqual({ ok: false, message: "That waitlist entry no longer exists." });
  });

  it("never deletes a checkout that is not on the waitlist", async () => {
    const [paid] = await db
      .insert(schema.checkouts)
      .values({ name: "Paid Test", email: "paid@example.com", phone: "555", timezone: "UTC", plan: "monthly", months: 1, amountCents: 100, currency: "USD", status: "paid" })
      .returning({ id: schema.checkouts.id });
    expect(await deleteWaitlistEntry(db, paid.id, "Paid Test")).toEqual({ ok: false, message: "That waitlist entry no longer exists." });
    expect(await db.select().from(schema.checkouts)).toHaveLength(1);
  });

  it("deletes several entries and their intakes with the word delete, an audit row each, and never a checkout off the waitlist", async () => {
    const queued = await entry("Queued Test", 2);
    const unstarted = await entry("Unstarted Test", 0.5, { intake: false });
    const [paid] = await db
      .insert(schema.checkouts)
      .values({ name: "Paid Test", email: "paid@example.com", phone: "555", timezone: "UTC", plan: "monthly", months: 1, amountCents: 100, currency: "USD", status: "paid" })
      .returning({ id: schema.checkouts.id });
    expect(await deleteWaitlistEntries(db, [queued], "Queued Test")).toEqual({ ok: false, message: "Type the word delete to confirm." });
    expect(await deleteWaitlistEntries(db, [], "delete")).toEqual({ ok: false, message: "Tick the waitlist entries to delete." });
    const [open] = await db
      .insert(schema.checkouts)
      .values({ name: "Open Test", email: "open@example.com", phone: "555", timezone: "UTC", plan: "monthly", months: 1, amountCents: 100, currency: "USD", status: "open" })
      .returning({ id: schema.checkouts.id });
    expect(await deleteWaitlistEntries(db, [paid.id], "delete")).toEqual({ ok: false, message: "Those waitlist entries no longer exist." });
    expect(await deleteWaitlistEntries(db, [open.id], "delete")).toEqual({ ok: false, message: "Those waitlist entries no longer exist." });
    expect(await deleteWaitlistEntries(db, [queued, unstarted, queued, paid.id, open.id], " Delete ")).toEqual({ ok: true, deleted: 2, paying: 0 });
    expect((await db.select({ id: schema.checkouts.id }).from(schema.checkouts)).map((r) => r.id).sort()).toEqual([paid.id, open.id].sort());
    expect(await db.select().from(schema.intakes)).toEqual([]);
    const audit = await db.select({ action: schema.auditLog.action, entityId: schema.auditLog.entityId, meta: schema.auditLog.meta }).from(schema.auditLog);
    expect(audit).toHaveLength(2);
    expect(audit).toEqual(expect.arrayContaining([queued, unstarted].map((entityId) => ({ action: "waitlist.delete", entityId, meta: null }))));
  });

  it("counts for a dry run what the purge would delete", async () => {
    await entry("Unstarted Test", 30 / 24, { intake: false });
    await entry("Recent Unstarted Test", 20 / 24, { intake: false });
    await entry("Old Test", 400);
    await entry("Queued Test", 2);
    expect(await countWaitlistPurge(db, new Date())).toBe(2);
  });
});

describe("offering a spot", () => {
  /** Marks the entry as paying: a session stored on it, or (`pending`) its bank payment settling. */
  const paying = (id: string, pending = false) =>
    db.update(schema.checkouts).set({ stripeSessionId: `cs_test_${id.slice(0, 8)}`, sessionStartedAt: new Date(), ...(pending ? { status: "pending" as const } : {}) }).where(eq(schema.checkouts.id, id));

  it("makes a link for an entry with its intake in, and a new one replaces it", async () => {
    const id = await entry("Jordan Test", 3);
    const first = await offerSpot(db, id);
    const second = await offerSpot(db, id);
    expect(first.ok && second.ok).toBe(true);
    const [row] = await db.select().from(schema.checkouts);
    expect(row.offerTokenHash).toBe(second.ok ? hashIntakeToken(second.token) : null);
    expect(row.offeredAt).toBeInstanceOf(Date);
    expect((await listWaitlist(db, new Date()))[0].state).toBe("offered");
    expect(await db.select({ action: schema.auditLog.action, id: schema.auditLog.entityId, meta: schema.auditLog.meta }).from(schema.auditLog)).toEqual([
      { action: "waitlist.offer", id, meta: null },
      { action: "waitlist.offer", id, meta: null },
    ]);
  });

  it("refuses an entry without its intake, one gone or not on the waitlist, and one paying", async () => {
    const gone = { ok: false, message: "That waitlist entry no longer exists." };
    expect(await offerSpot(db, await entry("Blake Test", 1, { intake: false }))).toEqual(gone);
    expect(await offerSpot(db, "00000000-0000-4000-8000-000000000009")).toEqual(gone);
    const id = await entry("Jordan Test", 3);
    await paying(id);
    expect(await offerSpot(db, id)).toEqual({ ok: false, message: PAYING });
    await paying(id, true);
    expect(await offerSpot(db, id)).toEqual({ ok: false, message: PAYING });
    expect(await db.select().from(schema.auditLog)).toEqual([]);
  });

  it("lists a paying entry as Paying, settling ones too, and will not delete either", async () => {
    const open = await entry("Jordan Test", 3, { offeredDaysAgo: 1 });
    const settling = await entry("Casey Test", 2, { offeredDaysAgo: 1 });
    await paying(open);
    await paying(settling, true);
    expect((await listWaitlist(db, new Date())).map((e) => [e.name, e.state])).toEqual([
      ["Jordan Test", "paying"],
      ["Casey Test", "paying"],
    ]);
    expect(await countNewWaitlistEntries(db)).toBe(2);
    expect(await deleteWaitlistEntry(db, open, "Jordan Test")).toEqual({ ok: false, message: PAYING });
    expect(await deleteWaitlistEntry(db, settling, "Casey Test")).toEqual({ ok: false, message: PAYING });
    expect(await db.select({ id: schema.checkouts.id }).from(schema.checkouts)).toHaveLength(2);
    expect(await deleteWaitlistEntries(db, [open, settling], "delete")).toEqual({ ok: false, message: PAYING });
    const waiting = await entry("Riley Test", 1);
    expect(await deleteWaitlistEntries(db, [open, settling, waiting.toUpperCase()], "delete")).toEqual({ ok: true, deleted: 1, paying: 2 });
    expect(await db.select({ id: schema.checkouts.id }).from(schema.checkouts)).toHaveLength(2);
    // Neither is purged or counted as due.
    await db.update(schema.checkouts).set({ waitlistedAt: new Date(Date.now() - 400 * DAY) });
    expect(await countWaitlistPurge(db, new Date())).toBe(0);
  });

  it("counts a payment in flight as offered, never as waiting, as site_capacity does", async () => {
    const id = await entry("Jordan Test", 3, { offeredDaysAgo: 20 });
    expect(await capacityStatus(db)).toMatchObject({ offered: 0, waiting: 1 });
    await paying(id);
    expect(await capacityStatus(db)).toMatchObject({ taken: 0, offered: 1, waiting: 0 });
    await paying(id, true);
    expect(await capacityStatus(db)).toMatchObject({ taken: 1, offered: 0, waiting: 0 });
  });
});
