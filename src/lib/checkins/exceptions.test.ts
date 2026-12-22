import { asc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import * as schema from "../../db/schema";
import { applyMigrations } from "../../db/migrate-sql";
import { listExceptions, removeException, setException, validateException } from "./exceptions";
import type { ClientSchedule, ScheduleRule } from "./schedule";
import { testPg } from "../../db/test-pg";

const rule = (effectiveFrom: string, days: number[]): ScheduleRule => ({
  effectiveFrom, days, mainWeekday: days[0], perDay: 1, photoGapMinutes: 180, deadlineHour: 12,
});
const mondays: ClientSchedule = { timezone: "America/New_York", rules: [rule("2026-09-07", [1])] };

// 2026-10-26 is a Monday.
const ok = (o: string, n: string, h: unknown = "", schedule = mondays, existing: { originalDate: string; newDate: string }[] = []) =>
  validateException({ originalDate: o, newDate: n, deadlineHour: h }, schedule, existing);

describe("validateException", () => {
  it("accepts a Monday moved to Tuesday, with or without a deadline hour", () => {
    expect(ok("2026-10-26", "2026-10-27")).toEqual({ ok: true, value: { originalDate: "2026-10-26", newDate: "2026-10-27", deadlineHour: null } });
    const r = ok("2026-10-26", "2026-10-27", "18");
    expect(r.ok && r.value.deadlineHour).toBe(18);
  });
  it("rejects a non-check-in weekday, same day, far moves, bad dates and bad hours", () => {
    expect(ok("2026-10-27", "2026-10-28")).toMatchObject({ ok: false, errors: { originalDate: expect.any(String) } });
    expect(ok("2026-10-26", "2026-10-26")).toMatchObject({ ok: false, errors: { newDate: expect.any(String) } });
    expect(ok("2026-10-26", "2026-12-01")).toMatchObject({ ok: false, errors: { newDate: expect.any(String) } });
    expect(ok("2026-02-30", "2026-03-01")).toMatchObject({ ok: false, errors: { originalDate: expect.any(String) } });
    expect(ok("2026-10-26", "2026-10-27", "24")).toMatchObject({ ok: false, errors: { deadlineHour: expect.any(String) } });
    expect(ok("2026-10-26", "2026-10-27", "1.5")).toMatchObject({ ok: false, errors: { deadlineHour: expect.any(String) } });
  });
  it("on a Tuesday and Friday schedule, moves either day but not onto the other", () => {
    const tueFri: ClientSchedule = { timezone: "America/New_York", rules: [rule("2026-09-08", [2, 5])] };
    expect(ok("2026-10-30", "2026-10-31", "", tueFri).ok).toBe(true);
    expect(ok("2026-10-27", "2026-10-28", "", tueFri).ok).toBe(true);
    expect(ok("2026-10-27", "2026-10-30", "", tueFri)).toEqual({ ok: false, errors: { newDate: "That day is already a check-in day" } });
    expect(ok("2026-10-26", "2026-10-28", "", tueFri)).toMatchObject({ ok: false, errors: { originalDate: expect.any(String) } });
  });
  it("judges both days by the schedule in force on each", () => {
    const changed: ClientSchedule = { timezone: "America/New_York", rules: [rule("2026-09-07", [1]), rule("2026-10-28", [3])] };
    expect(ok("2026-10-26", "2026-10-27", "", changed).ok).toBe(true);
    expect(ok("2026-10-26", "2026-10-28", "", changed)).toMatchObject({ ok: false, errors: { newDate: "That day is already a check-in day" } });
    expect(ok("2026-11-02", "2026-11-03", "", changed)).toMatchObject({ ok: false, errors: { originalDate: expect.any(String) } });
  });
  it("does not let two moves land on the same day, but lets a move be replaced", () => {
    const moved = [{ originalDate: "2026-10-19", newDate: "2026-10-27" }];
    expect(ok("2026-10-26", "2026-10-27", "", mondays, moved)).toEqual({ ok: false, errors: { newDate: "Another moved check-in already lands on that day" } });
    expect(ok("2026-10-19", "2026-10-27", "", mondays, moved).ok).toBe(true);
    expect(ok("2026-10-26", "2026-10-28", "", mondays, moved).ok).toBe(true);
  });
  it("cannot move a day anywhere on an every-day schedule", () => {
    const daily: ClientSchedule = { timezone: "America/New_York", rules: [rule("2026-09-07", [0, 1, 2, 3, 4, 5, 6])] };
    expect(ok("2026-10-26", "2026-10-27", "", daily)).toMatchObject({ ok: false, errors: { newDate: "That day is already a check-in day" } });
  });
});

describe("exceptions in the database", () => {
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

  it("sets, replaces, lists and removes, scoped to the client", async () => {
    await setException(db, a, { originalDate: "2026-10-26", newDate: "2026-10-27", deadlineHour: null });
    await setException(db, a, { originalDate: "2026-10-26", newDate: "2026-10-28", deadlineHour: 18 });
    await setException(db, a, { originalDate: "2026-09-07", newDate: "2026-09-08", deadlineHour: null });
    const list = await listExceptions(db, a, "2026-10-01");
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ originalDate: "2026-10-26", newDate: "2026-10-28", deadlineHour: 18 });
    expect(await removeException(db, b, list[0].id)).toBe(false);
    expect(await removeException(db, a, "nope")).toBe(false);
    // As long as an id and made of its characters, but not one: Postgres would refuse it with an error.
    expect(await removeException(db, a, "-".repeat(36))).toBe(false);
    expect(await removeException(db, "nope", list[0].id)).toBe(false);
    expect(await removeException(db, a, list[0].id)).toBe(true);
    expect(await listExceptions(db, a, "2026-10-01")).toEqual([]);
  });

  it("saves and removes a move together with its audit row, or not at all", async () => {
    const [{ id: c }] = await db.insert(schema.clients).values({ displayName: "C", timezone: "America/New_York" }).returning({ id: schema.clients.id });
    const move = { originalDate: "2026-10-26", newDate: "2026-10-27", deadlineHour: null };
    const listed = async () => (await listExceptions(db, c, "2026-10-01")).map((e) => e.newDate);
    const failing = async (what: () => Promise<unknown>) => {
      await db.execute(sql`create function no_audit() returns trigger language plpgsql as $$ begin raise exception 'audit refused'; end $$`);
      await db.execute(sql`create trigger no_audit before insert on audit_log for each row execute function no_audit()`);
      await expect(what()).rejects.toThrow();
      await db.execute(sql`drop function no_audit() cascade`);
    };
    await failing(() => setException(db, c, move));
    expect(await listed()).toEqual([]);
    expect(await setException(db, c, move)).toBe(true);
    const [{ id }] = await listExceptions(db, c, "2026-10-01");
    await failing(() => removeException(db, c, id));
    expect(await listed()).toEqual(["2026-10-27"]);
    expect(await removeException(db, c, id)).toBe(true);
    const audit = await db.select().from(schema.auditLog).where(eq(schema.auditLog.entityId, c)).orderBy(asc(schema.auditLog.at));
    expect(audit.map((r) => r.action)).toEqual(["schedule.exception.set", "schedule.exception.remove"]);
  });

  it("refuses a second move onto the same new day, even without validation", async () => {
    expect(await setException(db, b, { originalDate: "2026-10-27", newDate: "2026-10-28", deadlineHour: null })).toBe(true);
    expect(await setException(db, b, { originalDate: "2026-10-30", newDate: "2026-10-28", deadlineHour: null })).toBe(false);
    // Re-moving the same original day onto its own new day is still allowed.
    expect(await setException(db, b, { originalDate: "2026-10-27", newDate: "2026-10-28", deadlineHour: 15 })).toBe(true);
    const list = await listExceptions(db, b, "2026-10-01");
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ originalDate: "2026-10-27", deadlineHour: 15 });
  });
});
