import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigrations } from "../../db/migrate-sql";
import * as schema from "../../db/schema";
import { testPg } from "../../db/test-pg";
import { planInForce } from "../plan/in-force";
import { emptyPlan } from "../plan/types";
import { checkinLocalDate, loadTracker } from "./tracker-store";

const SCHEDULE = {
  timezone: "America/New_York",
  rules: [{ effectiveFrom: "2026-09-01", days: [1], mainWeekday: 1, perDay: 1, photoGapMinutes: 180, deadlineHour: 12 }],
};

describe("loadTracker", () => {
  const pg = testPg();
  const db = drizzle(pg, { schema });

  beforeAll(() => applyMigrations((s) => pg.exec(s)));
  afterAll(() => pg.close());

  /** A client with one logged Monday, and a plan with these cardio targets when given. */
  async function client(cardio?: { weeklyMinutes: number; stepGoal: number }) {
    const [{ id }] = await db.insert(schema.clients).values({ displayName: "Fake Client", timezone: SCHEDULE.timezone }).returning({ id: schema.clients.id });
    await db.insert(schema.trackerDays).values({ clientId: id, date: "2026-09-07", week: 1, weightLb: 180, steps: 9500, cardioMin: 30 });
    if (cardio) {
      const plan = emptyPlan();
      plan.cardio = { ...plan.cardio, ...cardio };
      await db.insert(schema.planVersions).values({ clientId: id, version: 1, data: plan });
    }
    return id;
  }

  it("has no targets with no plan", async () => {
    const { weeks } = await loadTracker(db, await client(), SCHEDULE);
    expect(weeks[0]).toMatchObject({ stepGoal: null, stepsMet: null, cardioTarget: null, cardioVsTarget: null, cardioMet: null, avgSteps: 9500, cardioMin: 30 });
  });

  it("treats a target of 0 as not set, so nothing is called met", async () => {
    const { weeks } = await loadTracker(db, await client({ weeklyMinutes: 0, stepGoal: 0 }), SCHEDULE);
    expect(weeks[0]).toMatchObject({ stepGoal: null, stepsMet: null, cardioTarget: null, cardioVsTarget: null, cardioMet: null });
  });

  it("compares with real targets", async () => {
    const { weeks } = await loadTracker(db, await client({ weeklyMinutes: 120, stepGoal: 9000 }), SCHEDULE);
    expect(weeks[0]).toMatchObject({ stepGoal: 9000, stepsMet: true, cardioTarget: 120, cardioVsTarget: -90, cardioMet: false });
  });

  it("has nothing read yet for a client with no rows", async () => {
    const [{ id }] = await db.insert(schema.clients).values({ displayName: "Fake Empty", timezone: SCHEDULE.timezone }).returning({ id: schema.clients.id });
    expect(await loadTracker(db, id, SCHEDULE)).toEqual({ days: [], weeks: [], readAt: null, ignored: 0, sources: { versions: [], imported: [] } });
  });

  it("judges each week against the plan in force that week, imported rows included", async () => {
    const [{ id }] = await db.insert(schema.clients).values({ displayName: "Fake History", timezone: SCHEDULE.timezone }).returning({ id: schema.clients.id });
    // Three Mondays, 9500 steps and 30 min cardio each.
    await db.insert(schema.trackerDays).values(
      ["2026-09-07", "2026-09-14", "2026-09-21"].map((date, i) => ({ clientId: id, date, week: i + 1, weightLb: 180, steps: 9500, cardioMin: 30 })),
    );
    await db.insert(schema.importedPlanLog).values({ clientId: id, fromWeek: 1, position: 1, steps: 9000, cardioSessions: 1, minPerSession: 30 });
    const plan = emptyPlan();
    plan.cardio = { ...plan.cardio, weeklyMinutes: 60, stepGoal: 10000 };
    await db.insert(schema.planVersions).values({ clientId: id, version: 1, data: plan, effectiveFromWeek: 3 });
    const { weeks, sources } = await loadTracker(db, id, SCHEDULE);
    expect(sources.imported).toHaveLength(1);
    expect(weeks.map((w) => [w.stepGoal, w.stepsMet, w.cardioTarget, w.cardioMet])).toEqual([
      [9000, true, 30, true],
      [9000, true, 30, true],
      [10000, false, 60, false],
    ]);
  });

  it("places each version by its stored week, null counting as week 1, whatever day it was saved", async () => {
    const [{ id }] = await db.insert(schema.clients).values({ displayName: "Fake Saved", timezone: SCHEDULE.timezone }).returning({ id: schema.clients.id });
    await db.insert(schema.trackerDays).values(
      ["2026-09-07", "2026-09-14", "2026-09-21"].map((date, i) => ({ clientId: id, date, week: i + 1, weightLb: 180, steps: 9500, cardioMin: 0 })),
    );
    const steps = (stepGoal: number) => {
      const plan = emptyPlan();
      plan.cardio = { ...plan.cardio, stepGoal };
      return plan;
    };
    await db.insert(schema.planVersions).values([
      { clientId: id, version: 1, data: steps(9000), createdAt: new Date("2026-08-20T15:00:00Z") },
      // Saved on 14 Sept, inside week 2; its stored week 3, not its save date, places it.
      { clientId: id, version: 2, data: steps(10000), effectiveFromWeek: 3, createdAt: new Date("2026-09-14T15:00:00Z") },
    ]);
    const { weeks, sources } = await loadTracker(db, id, SCHEDULE);
    expect(weeks.map((w) => w.stepGoal)).toEqual([9000, 9000, 10000]);
    expect(sources.versions.map((v) => v.effectiveFromWeek)).toEqual([null, 3]);
  });

  it("orders imported rows that start the same week by sheet row, so the later row wins", async () => {
    const [{ id }] = await db.insert(schema.clients).values({ displayName: "Fake Tie", timezone: SCHEDULE.timezone }).returning({ id: schema.clients.id });
    // The later sheet row is inserted first, so insertion order cannot decide.
    await db.insert(schema.importedPlanLog).values({ clientId: id, fromWeek: 2, position: 7, steps: 11000 });
    await db.insert(schema.importedPlanLog).values({ clientId: id, fromWeek: 2, position: 6, steps: 8000 });
    await db.insert(schema.importedPlanLog).values({ clientId: id, fromWeek: 1, position: 9, steps: 7000 });
    const { sources } = await loadTracker(db, id, SCHEDULE);
    expect(sources.imported.map((r) => r.steps)).toEqual([7000, 8000, 11000]);
    expect(planInForce(2, sources)?.stepGoal).toBe(11000);
    // Importing the same sheet row again is refused, not duplicated.
    await expect(db.insert(schema.importedPlanLog).values({ clientId: id, fromWeek: 2, position: 7, steps: 11000 })).rejects.toThrow();
  });
});

describe("checkinLocalDate", () => {
  it("prefers the imported due date over the day it arrived", () => {
    expect(checkinLocalDate({ dueDate: "2026-09-14", receivedAt: new Date("2026-09-16T12:00:00Z") }, "America/New_York")).toBe("2026-09-14");
  });

  it("takes the day in the client's zone near midnight", () => {
    const lateEvening = new Date("2026-09-15T03:30:00Z");
    expect(checkinLocalDate({ dueDate: null, receivedAt: lateEvening }, "America/New_York")).toBe("2026-09-14");
    expect(checkinLocalDate({ dueDate: null, receivedAt: lateEvening }, "Australia/Sydney")).toBe("2026-09-15");
  });
});
