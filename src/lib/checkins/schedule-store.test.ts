import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import * as schema from "../../db/schema";
import { applyMigrations } from "../../db/migrate-sql";
import { mainWeekdayOn } from "./schedule";
import { getSchedule, setScheduleRule, validateScheduleRule } from "./schedule-store";
import { testPg } from "../../db/test-pg";

const base = { days: [1], mainWeekday: 1, perDay: 1, photoGapMinutes: 180, deadlineHour: 12 };

const raw = {
  effectiveFrom: "2026-11-02",
  days: ["5", "1"],
  mainWeekday: "1",
  perDay: "1",
  photoGapMinutes: "180",
  deadlineHour: "12",
};
const check = (over: Partial<Record<keyof typeof raw, unknown>>) => validateScheduleRule({ ...raw, ...over });

describe("validateScheduleRule", () => {
  it("accepts a rule from a form, with sorted days", () => {
    expect(check({})).toEqual({
      ok: true,
      value: { effectiveFrom: "2026-11-02", days: [1, 5], mainWeekday: 1, perDay: 1, photoGapMinutes: 180, deadlineHour: 12, weekBoundary: "starts" },
    });
    expect(check({ days: [0, 1, 2, 3, 4, 5, 6], perDay: 6, photoGapMinutes: 15, deadlineHour: 0 }).ok).toBe(true);
    expect(check({ photoGapMinutes: 720, deadlineHour: 23 }).ok).toBe(true);
  });
  it("takes either week boundary and refuses anything else", () => {
    expect(validateScheduleRule({ ...raw, weekBoundary: "ends" })).toMatchObject({ ok: true, value: { weekBoundary: "ends" } });
    expect(validateScheduleRule({ ...raw, weekBoundary: "" })).toMatchObject({ ok: true, value: { weekBoundary: "starts" } });
    expect(validateScheduleRule({ ...raw, weekBoundary: "middle" })).toMatchObject({ ok: false, errors: { weekBoundary: expect.any(String) } });
  });
  it("rejects a bad start date", () => {
    expect(check({ effectiveFrom: "2026-02-30" })).toMatchObject({ ok: false, errors: { effectiveFrom: expect.any(String) } });
    expect(check({ effectiveFrom: undefined })).toMatchObject({ ok: false, errors: { effectiveFrom: expect.any(String) } });
  });
  it("rejects no days, repeated days, and days outside 0-6", () => {
    expect(check({ days: [] })).toMatchObject({ ok: false, errors: { days: expect.any(String) } });
    expect(check({ days: "1" })).toMatchObject({ ok: false, errors: { days: expect.any(String) } });
    expect(check({ days: [1, 1] })).toMatchObject({ ok: false, errors: { days: expect.any(String) } });
    expect(check({ days: [1, 7] })).toMatchObject({ ok: false, errors: { days: expect.any(String) } });
    expect(check({ days: [1, 2.5] })).toMatchObject({ ok: false, errors: { days: expect.any(String) } });
  });
  it("requires the main day to be one of the days", () => {
    expect(check({ mainWeekday: "3" })).toEqual({ ok: false, errors: { mainWeekday: "The main day must be one of the check-in days" } });
    expect(check({ mainWeekday: "" })).toMatchObject({ ok: false, errors: { mainWeekday: expect.any(String) } });
  });
  it("keeps the numbers in range and whole", () => {
    expect(check({ perDay: 0 })).toMatchObject({ ok: false, errors: { perDay: expect.any(String) } });
    expect(check({ perDay: 7 })).toMatchObject({ ok: false, errors: { perDay: expect.any(String) } });
    expect(check({ photoGapMinutes: 14 })).toMatchObject({ ok: false, errors: { photoGapMinutes: expect.any(String) } });
    expect(check({ photoGapMinutes: 721 })).toMatchObject({ ok: false, errors: { photoGapMinutes: expect.any(String) } });
    expect(check({ photoGapMinutes: "90.5" })).toMatchObject({ ok: false, errors: { photoGapMinutes: expect.any(String) } });
    expect(check({ deadlineHour: 24 })).toMatchObject({ ok: false, errors: { deadlineHour: expect.any(String) } });
    expect(check({ deadlineHour: "" })).toMatchObject({ ok: false, errors: { deadlineHour: expect.any(String) } });
  });
});

describe("schedules in the database", () => {
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let a: string;
  let b: string;
  beforeAll(async () => {
    const pg = testPg();
    await applyMigrations((s) => pg.exec(s));
    db = drizzle(pg, { schema });
    const rows = await db
      .insert(schema.clients)
      .values([
        { displayName: "A", timezone: "America/New_York" },
        { displayName: "B", timezone: "America/New_York" },
      ])
      .returning({ id: schema.clients.id });
    [a, b] = rows.map((r) => r.id);
  });

  it("saves the week boundary with the rule, and defaults it", async () => {
    const [{ id }] = await db.insert(schema.clients).values({ displayName: "C", timezone: "America/New_York" }).returning({ id: schema.clients.id });
    await setScheduleRule(db, id, { ...base, effectiveFrom: "2026-11-02" });
    await setScheduleRule(db, id, { ...base, effectiveFrom: "2026-12-07", weekBoundary: "ends" });
    expect((await getSchedule(db, id)).map((r) => r.weekBoundary)).toEqual(["starts", "ends"]);
    await db.delete(schema.auditLog).where(eq(schema.auditLog.entityId, id));
  });

  it("adds rules in date order, replaces one on the same date, and audits old and new", async () => {
    expect(await setScheduleRule(db, a, { ...base, effectiveFrom: "2026-11-02", days: [2, 5], mainWeekday: 2 })).toEqual({ ok: true });
    await setScheduleRule(db, a, { ...base, effectiveFrom: "2026-09-07" });
    await setScheduleRule(db, a, { ...base, effectiveFrom: "2026-11-02", days: [2, 5], mainWeekday: 5, perDay: 2 });
    await setScheduleRule(db, b, { ...base, effectiveFrom: "2026-01-05", days: [0], mainWeekday: 0 });

    const rules = await getSchedule(db, a);
    expect(rules.map((r) => [r.effectiveFrom, r.days, r.mainWeekday, r.perDay])).toEqual([
      ["2026-09-07", [1], 1, 1],
      ["2026-11-02", [2, 5], 5, 2],
    ]);
    expect(mainWeekdayOn({ timezone: "America/New_York", rules }, "2026-11-01")).toBe(1);
    expect(mainWeekdayOn({ timezone: "America/New_York", rules }, "2026-11-02")).toBe(5);

    const audit = await db.select().from(schema.auditLog).where(eq(schema.auditLog.entityId, a));
    expect(audit).toHaveLength(3);
    expect(audit.every((r) => r.action === "schedule.set")).toBe(true);
    const replaced = audit.find((r) => (r.meta as { before: unknown }).before !== null);
    expect(replaced?.meta).toMatchObject({ before: { mainWeekday: 2, perDay: 1 }, after: { mainWeekday: 5, perDay: 2 } });
  });

  it("refuses an unknown client without writing anything", async () => {
    const before = (await db.select().from(schema.auditLog)).length;
    const missing = { ok: false, message: "That client no longer exists." };
    expect(await setScheduleRule(db, "00000000-0000-4000-8000-000000000000", { ...base, effectiveFrom: "2026-11-02" })).toEqual(missing);
    expect(await setScheduleRule(db, "nope", { ...base, effectiveFrom: "2026-11-02" })).toEqual(missing);
    // As long as an id and made of its characters, but not one: Postgres would refuse it with an error.
    expect(await setScheduleRule(db, "-".repeat(36), { ...base, effectiveFrom: "2026-11-02" })).toEqual(missing);
    expect((await db.select().from(schema.auditLog)).length).toBe(before);
  });

  it("rejects rows that break the table's checks", async () => {
    const row = { clientId: b, effectiveFrom: "2026-12-07", ...base };
    await expect(db.insert(schema.checkinSchedules).values({ ...row, perDay: 0 })).rejects.toThrow();
    await expect(db.insert(schema.checkinSchedules).values({ ...row, deadlineHour: 24 })).rejects.toThrow();
    await expect(db.insert(schema.checkinSchedules).values({ ...row, photoGapMinutes: 10 })).rejects.toThrow();
    await expect(db.insert(schema.checkinSchedules).values({ ...row, days: [], mainWeekday: 1 })).rejects.toThrow();
    await expect(db.insert(schema.checkinSchedules).values({ ...row, days: [1, 7] })).rejects.toThrow();
    await expect(db.insert(schema.checkinSchedules).values({ ...row, mainWeekday: 3 })).rejects.toThrow();
    await db.insert(schema.checkinSchedules).values(row);
  });
});
