import { drizzle } from "drizzle-orm/pglite";
import { eq, sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as schema from "../../db/schema";
import { applyMigrations } from "../../db/migrate-sql";
import { testPg } from "../../db/test-pg";
import { answersInOrder, getIntakePanel, getIntakesByCheckouts, intakeBirthDate, markIntakesSeen, newIntakeLink, signedWaiver } from "./panel";
import { newIntakes } from "./notice";
import { intakeLinkState } from "./submit";
import { newIntakeToken } from "./token";
import { WAIVER, WAIVER_V1 } from "./waiver";

// Fictional people only: example.com addresses and 555 numbers.
// 15 Nov 2026, 3:00 AM UTC: still Saturday 14 Nov in Chicago.
const NOW = new Date("2026-11-15T03:00:00Z");
const DAY = 86_400_000;

let db: ReturnType<typeof drizzle<typeof schema>>;
let n = 0;

beforeAll(async () => {
  const pg = testPg();
  await applyMigrations((s) => pg.exec(s));
  db = drizzle(pg, { schema });
});

beforeEach(async () => {
  for (const t of [schema.checkinSchedules, schema.payments, schema.checkouts, schema.auditLog]) await db.delete(t);
  await db.delete(schema.clients);
});

async function client(name = "Avery Test", email = "avery@example.com", status: (typeof schema.clientStatus.enumValues)[number] = "paid") {
  const [c] = await db
    .insert(schema.clients)
    .values({ displayName: name, email, timezone: "America/Chicago", status, createdAt: new Date(NOW.getTime() - 2 * DAY) })
    .returning();
  return c;
}

/** A checkout of the client's (paid unless said otherwise), made a day before NOW, with its stored link hash. */
async function checkout(c: typeof schema.clients.$inferSelect, over: Partial<typeof schema.checkouts.$inferInsert> = {}) {
  const { hash } = newIntakeToken();
  const [row] = await db
    .insert(schema.checkouts)
    .values({
      name: c.displayName,
      email: c.email ?? "",
      phone: "(555) 555-0100",
      timezone: c.timezone,
      plan: "upfront",
      months: 3,
      amountCents: 45000,
      currency: "USD",
      status: "paid",
      clientId: c.id,
      intakeTokenHash: hash,
      createdAt: new Date(NOW.getTime() - DAY + ++n),
      ...over,
    })
    .returning();
  return row;
}

async function intake(checkoutId: string, clientId: string | null, over: Partial<typeof schema.intakes.$inferInsert> = {}) {
  const [row] = await db
    .insert(schema.intakes)
    .values({
      checkoutId,
      clientId,
      formVersion: 1,
      answers: { goal: "Build muscle", meals: "4", restDays: ["6", "0"], height: "5 ft 10", weight: "185 lb", health: "None", checkinDay: "4" },
      checkinWeekday: 4,
      waiverVersion: WAIVER.version,
      waiverSha256: WAIVER.sha256,
      signedName: "Avery Test",
      signedAt: NOW,
      submittedAt: NOW,
      ...over,
    })
    .returning();
  return row;
}

describe("the intake panel", () => {
  it("lists the answers in form order, with day names and blanks, beside the current schedule and the signed waiver", async () => {
    const c = await client();
    await intake((await checkout(c)).id, c.id);
    await db.insert(schema.checkinSchedules).values({ clientId: c.id, effectiveFrom: "2026-11-01", days: [1], mainWeekday: 1 });
    const panel = await getIntakePanel(db, c.id, NOW);
    expect(panel?.intake?.answers.map((a) => a.id)).toEqual([
      "checkinDay",
      "about",
      "goal",
      "meals",
      "protein",
      "carbs",
      "fats",
      "fruits",
      "liftDays",
      "restDays",
      "lagging",
      "height",
      "weight",
      "health",
      "questions",
    ]);
    const byId = Object.fromEntries(panel!.intake!.answers.map((a) => [a.id, a.answer]));
    expect(byId).toMatchObject({ about: null, goal: "Build muscle", meals: "4", restDays: "Saturday, Sunday", checkinDay: "Thursday", lagging: null });
    expect(panel).toMatchObject({
      currentWeekday: 1,
      canMakeLink: false,
      intake: { unseen: true, askedWeekday: 4, waiver: { signedName: "Avery Test", version: 1, text: WAIVER_V1, problem: null } },
    });
  });

  it("has no current day without a schedule, and nothing to show for a client with no intake and no checkout", async () => {
    const c = await client();
    await intake((await checkout(c)).id, c.id);
    expect(await getIntakePanel(db, c.id, NOW)).toMatchObject({ currentWeekday: null });
    const other = await client("Blake Test", "blake@example.com");
    expect(await getIntakePanel(db, other.id, NOW)).toBeNull();
    expect(await getIntakePanel(db, "00000000-0000-4000-8000-000000000000", NOW)).toBeNull();
  });

  it("will not show waiver text whose hash does not match, or a version it does not know", () => {
    expect(signedWaiver(1, WAIVER.sha256)).toEqual({ text: WAIVER_V1, problem: null });
    expect(signedWaiver(1, "0".repeat(64))).toEqual({ text: null, problem: "text_mismatch" });
    expect(signedWaiver(9, WAIVER.sha256)).toEqual({ text: null, problem: "unknown_version" });
  });

  it("shows a date of birth with the age on the client's own date, and flags one under 18", async () => {
    const c = await client();
    // NOW is still 14 Nov in Chicago: the 15 Nov birthday has not come there yet.
    await intake((await checkout(c)).id, c.id, { formVersion: 2, answers: { goal: "Build muscle", birthDate: "2008-11-15", checkinDay: "4" } });
    const answers = (await getIntakePanel(db, c.id, NOW))!.intake!.answers;
    expect(answers.map((a) => a.id).slice(10, 13)).toEqual(["lagging", "birthDate", "height"]);
    expect(answers.find((a) => a.id === "birthDate")).toEqual({ id: "birthDate", label: "Date of birth", answer: "15 November 2008, age 17", under18: true });
    expect(answersInOrder(2, { birthDate: "2008-11-15" }, "2026-11-15").find((a) => a.id === "birthDate")).toEqual({
      id: "birthDate",
      label: "Date of birth",
      answer: "15 November 2008, age 18",
    });
  });

  it("flags a video call asked for, with the times under it, and leaves the times out when no call was wanted", async () => {
    const c = await client();
    await intake((await checkout(c)).id, c.id, { formVersion: 3, answers: { goal: "Build muscle", checkinDay: "4", call: "yes", callTimes: "Weekday evenings, Central" } });
    const answers = (await getIntakePanel(db, c.id, NOW))!.intake!.answers;
    expect(answers.map((a) => a.id).slice(-4)).toEqual(["health", "call", "callTimes", "questions"]);
    expect(answers.find((a) => a.id === "call")).toEqual({
      id: "call",
      label: "Would you like a video call with me before your plan starts?",
      answer: "Yes",
      callAsked: true,
    });
    expect(answers.find((a) => a.id === "callTimes")).toEqual({ id: "callTimes", label: "When are you free for a call?", answer: "Weekday evenings, Central" });
    const no = answersInOrder(3, { call: "no", callTimes: "kept by mistake" }, "2026-11-15");
    expect(no.find((a) => a.id === "call")).toEqual({ id: "call", label: expect.any(String), answer: "No" });
    expect(no.map((a) => a.id)).not.toContain("callTimes");
    // An earlier version never asked: no call answer at all.
    expect(answersInOrder(2, {}, "2026-11-15").map((a) => a.id)).not.toContain("call");
  });

  it("ages a waitlist entry's date of birth in the time zone given at checkout, not in UTC", async () => {
    const c = await client();
    // NOW is 15 Nov in UTC but still 14 Nov in Chicago, the checkout's zone: the 18th birthday has not come there yet.
    const row = await checkout(c, { clientId: null, status: "waitlist", timezone: "America/Chicago", waitlistedAt: NOW, intakeNeeded: true });
    await intake(row.id, null, { formVersion: 2, answers: { birthDate: "2008-11-15" } });
    const dob = (await getIntakesByCheckouts(db, [row.id], NOW)).get(row.id)!.answers.find((a) => a.id === "birthDate");
    expect(dob).toEqual({ id: "birthDate", label: "Date of birth", answer: "15 November 2008, age 17", under18: true });
    expect(answersInOrder(2, { birthDate: "2008-11-15" }, NOW.toISOString().slice(0, 10)).find((a) => a.id === "birthDate")?.under18).toBeUndefined();
  });

  it("loads many checkouts' intakes in one call, each with its own answers, zone and waiver, leaving out a checkout with none", async () => {
    const c = await client();
    const chicago = await checkout(c, { clientId: null, status: "waitlist", timezone: "America/Chicago", waitlistedAt: NOW, intakeNeeded: true });
    const utc = await checkout(c, { clientId: null, status: "waitlist", timezone: "UTC", waitlistedAt: NOW, intakeNeeded: true });
    const none = await checkout(c, { clientId: null, status: "waitlist", waitlistedAt: NOW, intakeNeeded: true });
    const first = await intake(chicago.id, null, { formVersion: 2, answers: { birthDate: "2008-11-15" }, seenAt: NOW });
    const second = await intake(utc.id, null, { formVersion: 2, answers: { birthDate: "2008-11-15" }, checkinWeekday: 2, signedName: "Blake Test", waiverSha256: "0".repeat(64) });
    const many = await getIntakesByCheckouts(db, [chicago.id, utc.id, none.id], NOW);
    expect([...many.keys()].sort()).toEqual([chicago.id, utc.id].sort());
    expect(many.get(chicago.id)).toEqual({
      id: first.id,
      submittedAt: NOW,
      seenAt: NOW,
      answers: answersInOrder(2, { birthDate: "2008-11-15" }, "2026-11-14"),
      askedWeekday: 4,
      waiver: { signedName: "Avery Test", signedAt: NOW, version: 1, text: WAIVER_V1, problem: null },
    });
    expect(many.get(utc.id)).toEqual({
      id: second.id,
      submittedAt: NOW,
      seenAt: null,
      answers: answersInOrder(2, { birthDate: "2008-11-15" }, "2026-11-15"),
      askedWeekday: 2,
      waiver: { signedName: "Blake Test", signedAt: NOW, version: 1, text: null, problem: "text_mismatch" },
    });
    expect(many.get(chicago.id)?.answers.find((a) => a.id === "birthDate")?.under18).toBe(true);
    expect(many.get(utc.id)?.answers.find((a) => a.id === "birthDate")?.under18).toBeUndefined();
    expect((await getIntakesByCheckouts(db, [], NOW)).size).toBe(0);
  });

  it("still shows a version 1 intake, which has no date of birth, as it was asked", () => {
    const answers = answersInOrder(1, { goal: "Build muscle" }, "2026-11-15");
    expect(answers.map((a) => a.id)).not.toContain("birthDate");
    expect(answers).toHaveLength(15);
  });

  it("finds the date of birth of the newest intake that has one, for the plan editor", async () => {
    const c = await client();
    expect(await intakeBirthDate(db, c.id)).toBeNull();
    await intake((await checkout(c)).id, c.id, { formVersion: 2, answers: { birthDate: "1990-12-05" }, submittedAt: new Date(NOW.getTime() - DAY) });
    await intake((await checkout(c)).id, c.id, { submittedAt: NOW });
    expect(await intakeBirthDate(db, c.id)).toBe("1990-12-05");
    await intake((await checkout(c)).id, c.id, { formVersion: 2, answers: { birthDate: "not a date" }, submittedAt: new Date(NOW.getTime() + DAY) });
    expect(await intakeBirthDate(db, c.id)).toBe("1990-12-05");
  });

  it("lists a form version it does not know by the stored answers", () => {
    expect(answersInOrder(9, { goal: "Build muscle", days: ["1", "2"] }, "2026-11-15")).toEqual([
      { id: "goal", label: "goal", answer: "Build muscle" },
      { id: "days", label: "days", answer: "1, 2" },
    ]);
  });
});

describe("mark read", () => {
  it("marks every unread intake of the client, with an audit row, and leaves other clients alone", async () => {
    const a = await client();
    const b = await client("Blake Test", "blake@example.com");
    await intake((await checkout(a)).id, a.id);
    await intake((await checkout(b)).id, b.id);
    expect(await markIntakesSeen(db, a.id, "not a time", NOW)).toBe(0);
    expect(await markIntakesSeen(db, a.id, NOW.toISOString(), NOW)).toBe(1);
    expect(await markIntakesSeen(db, a.id, NOW.toISOString(), NOW)).toBe(0);
    expect((await getIntakePanel(db, a.id, NOW))?.intake?.unseen).toBe(false);
    expect((await getIntakePanel(db, b.id, NOW))?.intake?.unseen).toBe(true);
    const audit = await db.select().from(schema.auditLog);
    expect(audit).toEqual([expect.objectContaining({ action: "intake.seen", entity: "client", entityId: a.id, meta: { count: 1 } })]);
  });

  it("marks them together with the audit row, or not at all", async () => {
    const c = await client();
    await intake((await checkout(c)).id, c.id);
    await db.execute(sql`create function no_audit() returns trigger language plpgsql as $$ begin raise exception 'audit refused'; end $$`);
    await db.execute(sql`create trigger no_audit before insert on audit_log for each row execute function no_audit()`);
    await expect(markIntakesSeen(db, c.id, NOW.toISOString(), NOW)).rejects.toThrow();
    await db.execute(sql`drop function no_audit() cascade`);
    expect((await newIntakes(db)).total).toBe(1);
    expect(await markIntakesSeen(db, c.id, NOW.toISOString(), NOW)).toBe(1);
    expect((await newIntakes(db)).total).toBe(0);
  });
});

describe("mark read up to the intake shown", () => {
  it("leaves an intake sent after the one the page showed unread", async () => {
    const c = await client();
    await intake((await checkout(c)).id, c.id, { submittedAt: new Date(NOW.getTime() - 60_000) });
    await intake((await checkout(c)).id, c.id, { submittedAt: NOW });
    expect(await markIntakesSeen(db, c.id, new Date(NOW.getTime() - 60_000).toISOString(), NOW)).toBe(1);
    expect((await newIntakes(db)).total).toBe(1);
  });
});

describe("new intake link", () => {
  it("replaces the stored hash for a paid checkout with no intake, so only the new link works", async () => {
    const c = await client();
    const co = await checkout(c);
    expect((await getIntakePanel(db, c.id, NOW))?.canMakeLink).toBe(true);
    const first = await newIntakeLink(db, c.id);
    const second = await newIntakeLink(db, c.id);
    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(second).not.toBe(first);
    const [row] = await db.select().from(schema.checkouts).where(eq(schema.checkouts.id, co.id));
    expect(row.intakeTokenHash).not.toBe(co.intakeTokenHash);
    expect(await intakeLinkState(db, first)).toBe("invalid");
    expect(await intakeLinkState(db, second)).toBe("form");
    const audit = await db.select().from(schema.auditLog);
    expect(audit).toHaveLength(2);
    expect(audit[0]).toMatchObject({ action: "intake.link", entity: "checkout", entityId: co.id, meta: { clientId: c.id } });
    expect(JSON.stringify(audit)).not.toContain(second);
  });

  it("works for a pending bank payment under the client's email", async () => {
    const c = await client("Avery Test", "avery@example.com", "lapsed");
    const co = await checkout(c, { status: "pending", clientId: null, email: "AVERY@example.com" });
    const token = await newIntakeLink(db, c.id);
    expect(await intakeLinkState(db, token)).toBe("form");
    const [row] = await db.select().from(schema.checkouts).where(eq(schema.checkouts.id, co.id));
    expect(row.intakeTokenHash).not.toBe(co.intakeTokenHash);
  });

  it("is not offered once the latest checkout has its intake, for an open checkout, or for a returning client who skips the form", async () => {
    const c = await client();
    await intake((await checkout(c)).id, c.id);
    expect(await newIntakeLink(db, c.id)).toBeNull();
    expect((await getIntakePanel(db, c.id, NOW))?.canMakeLink).toBe(false);

    const open = await client("Blake Test", "blake@example.com");
    await checkout(open, { status: "open", clientId: null });
    expect(await newIntakeLink(db, open.id)).toBeNull();
    expect(await getIntakePanel(db, open.id, NOW)).toBeNull();

    // An active client buying again skips the intake, so a link would only say "no form needed".
    const active = await client("Casey Test", "casey@example.com", "active");
    await checkout(active);
    expect(await newIntakeLink(db, active.id)).toBeNull();
    expect(await db.select().from(schema.auditLog)).toEqual([]);
  });
});

describe("the new intake banner", () => {
  it("names only clients with a linked, unread intake, the longest waiting first, up to five", async () => {
    const names = ["Avery", "Blake", "Casey", "Drew", "Emery", "Finley"];
    const made = [];
    for (const [i, first] of names.entries()) {
      const c = await client(`${first} Test`, `${first.toLowerCase()}@example.com`);
      await intake((await checkout(c)).id, c.id, { submittedAt: new Date(NOW.getTime() - (10 - i) * 60_000) });
      made.push(c);
    }
    // A pending bank payer's intake is not linked yet, and a read one no longer counts.
    const pending = await client("Gray Test", "gray@example.com");
    await intake((await checkout(pending, { status: "pending", clientId: null })).id, null);
    await markIntakesSeen(db, made[1].id, NOW.toISOString(), NOW);

    const fresh = await newIntakes(db);
    expect(fresh.total).toBe(5);
    expect(fresh.named.map((c) => c.name)).toEqual(["Avery Test", "Casey Test", "Drew Test", "Emery Test", "Finley Test"]);
    expect(fresh.named[0].id).toBe(made[0].id);

    const late = await client("Harper Test", "harper@example.com");
    await intake((await checkout(late)).id, late.id);
    expect(await newIntakes(db)).toMatchObject({ total: 6, named: { length: 5 } });
  });

  it("counts a client once however many intakes they have", async () => {
    const c = await client();
    await intake((await checkout(c)).id, c.id);
    await intake((await checkout(c)).id, c.id);
    expect(await newIntakes(db)).toEqual({ total: 1, named: [{ id: c.id, name: "Avery Test" }] });
  });
});

describe("which checkout gets a new link", () => {
  it("offers it for a lapsed client coming back with an older intake on file", async () => {
    const c = await client("Avery Test", "avery@example.com", "lapsed");
    await intake((await checkout(c, { createdAt: new Date(NOW.getTime() - 90 * DAY) })).id, c.id);
    const fresh = await checkout(c, { intakeNeeded: true });
    const panel = await getIntakePanel(db, c.id, NOW);
    expect(panel).toMatchObject({ canMakeLink: true, intake: { answers: expect.any(Array) } });
    const token = await newIntakeLink(db, c.id);
    const [row] = await db.select().from(schema.checkouts).where(eq(schema.checkouts.id, fresh.id));
    expect(row.intakeTokenHash).not.toBe(fresh.intakeTokenHash);
    expect(await intakeLinkState(db, token)).toBe("form");
  });

  it("still offers it for a first checkout never filled in when the payer later bought again", async () => {
    const c = await client("Avery Test", "avery@example.com", "active");
    const first = await checkout(c, { intakeNeeded: true, createdAt: new Date(NOW.getTime() - 40 * DAY) });
    const again = await checkout(c, { intakeNeeded: false });
    expect((await getIntakePanel(db, c.id, NOW))?.canMakeLink).toBe(true);
    await newIntakeLink(db, c.id);
    const rows = await db.select().from(schema.checkouts);
    expect(rows.find((r) => r.id === first.id)?.intakeTokenHash).not.toBe(first.intakeTokenHash);
    expect(rows.find((r) => r.id === again.id)?.intakeTokenHash).toBe(again.intakeTokenHash);
  });

  it("offers it for an archived client whose paid checkout still needs the form, and not once it is in", async () => {
    const c = await client("Avery Test", "avery@example.com", "archived");
    const co = await checkout(c, { intakeNeeded: true });
    expect((await getIntakePanel(db, c.id, NOW))?.canMakeLink).toBe(true);
    await intake(co.id, c.id);
    expect((await getIntakePanel(db, c.id, NOW))?.canMakeLink).toBe(false);
    expect(await newIntakeLink(db, c.id)).toBeNull();
  });

  it("stops at the newest checkout with an intake, so an older stint's missing one is not offered", async () => {
    const c = await client("Avery Test", "avery@example.com", "paid");
    await checkout(c, { intakeNeeded: true, createdAt: new Date(NOW.getTime() - 200 * DAY) });
    await intake((await checkout(c, { intakeNeeded: true })).id, c.id);
    expect((await getIntakePanel(db, c.id, NOW))?.canMakeLink).toBe(false);
    expect(await newIntakeLink(db, c.id)).toBeNull();
  });
});
