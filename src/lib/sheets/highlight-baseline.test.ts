import { drizzle } from "drizzle-orm/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../../db/migrate-sql";
import * as schema from "../../db/schema";
import { testPg } from "../../db/test-pg";
import { type Plan, emptyPlan } from "../plan/types";
import { highlightBaseline } from "./highlight-baseline";

let db: ReturnType<typeof drizzle<typeof schema>>;
let clientId: string;

beforeEach(async () => {
  const pg = testPg();
  await applyMigrations((s) => pg.exec(s));
  db = drizzle(pg, { schema });
  [{ id: clientId }] = await db.insert(schema.clients).values({ displayName: "Test Client", timezone: "Etc/UTC" }).returning({ id: schema.clients.id });
  return () => pg.close();
});

const at = (iso: string) => new Date(`2026-12-${iso}Z`);
/** A blank plan whose High Day meal 1 holds `food`, so each version can be told apart. */
const planWith = (food: string): Plan => {
  const plan = emptyPlan();
  plan.meals.high[0].carb1 = { food, amount: 1 };
  return plan;
};
const saveVersion = (version: number, createdAt: Date) => db.insert(schema.planVersions).values({ clientId, version, data: planWith(`v${version}`), createdAt });
const checkIn = (receivedAt: Date, dueDate: string | null = null) => db.insert(schema.checkins).values({ clientId, receivedAt, week: 1, dueDate });
const sheetWrite = (action: string, when: Date, meta: unknown, entityId = clientId) => db.insert(schema.auditLog).values({ action, entity: "client", entityId, at: when, meta });

describe("highlightBaseline", () => {
  it("has none before the client's first check-in", async () => {
    await saveVersion(1, at("01T10:00:00"));
    expect(await highlightBaseline(db, clientId)).toEqual({ none: "no check-in yet" });
  });

  it("takes the version the newest sheet write at or before the latest check-in recorded, over later writes and later saves", async () => {
    for (const v of [1, 2, 3, 4]) await saveVersion(v, at(`0${v}T10:00:00`));
    await checkIn(at("02T12:00:00"));
    await checkIn(at("05T12:00:00"));
    await sheetWrite("sheet.draft.make", at("01T11:00:00"), { planVersion: 1 });
    await sheetWrite("sheet.update", at("05T12:00:00"), { planVersion: 2 });
    // After the check-in, another client's, a write with no usable version, and an action that writes no plan.
    await sheetWrite("sheet.update", at("05T12:00:01"), { planVersion: 4 });
    const [{ id: otherId }] = await db.insert(schema.clients).values({ displayName: "Other", timezone: "Etc/UTC" }).returning({ id: schema.clients.id });
    await sheetWrite("sheet.update", at("04T12:00:00"), { planVersion: 3 }, otherId);
    await sheetWrite("sheet.link", at("04T12:00:00"), { planVersion: 3 });
    const got = await highlightBaseline(db, clientId);
    expect(got).toMatchObject({ version: 2, checkin: { receivedAt: at("05T12:00:00"), dueDate: null } });
    expect("plan" in got && got.plan.meals.high[0].carb1.food).toBe("v2");
  });

  it("skips a sheet write whose version is not a number, and falls back to the newest version saved at or before the check-in", async () => {
    for (const v of [1, 2, 3]) await saveVersion(v, at(`0${v}T10:00:00`));
    await checkIn(at("02T10:00:00"));
    await sheetWrite("sheet.update", at("01T12:00:00"), { planVersion: "1" });
    await sheetWrite("sheet.update", at("01T13:00:00"), null);
    const got = await highlightBaseline(db, clientId);
    expect(got).toMatchObject({ version: 2, checkin: { receivedAt: at("02T10:00:00"), dueDate: null } });
    expect("plan" in got && got.plan.meals.high[0].carb1.food).toBe("v2");
  });

  it("takes a conversion's version, and counts a write or a save at the check-in's very instant as before it", async () => {
    for (const v of [1, 2, 3]) await saveVersion(v, at(`0${v}T10:00:00`));
    await checkIn(at("01T12:00:00"));
    await checkIn(at("04T12:00:00"), "2026-12-03");
    await sheetWrite("sheet.convert", at("02T12:00:00"), { planVersion: 2, cellsWritten: 10 });
    expect(await highlightBaseline(db, clientId)).toMatchObject({ version: 2, checkin: { receivedAt: at("04T12:00:00"), dueDate: "2026-12-03" } });
    await sheetWrite("sheet.update", at("04T12:00:00"), { planVersion: 3 });
    expect(await highlightBaseline(db, clientId)).toMatchObject({ version: 3 });
  });

  it("counts a plan saved at the check-in's very instant as on the sheet then", async () => {
    await saveVersion(1, at("01T10:00:00"));
    await saveVersion(2, at("02T10:00:00"));
    await checkIn(at("02T10:00:00"));
    expect(await highlightBaseline(db, clientId)).toMatchObject({ version: 2 });
  });

  it("has none when no plan was saved by the check-in, or the recorded version is gone", async () => {
    await saveVersion(1, at("03T10:00:00"));
    await checkIn(at("02T10:00:00"));
    expect(await highlightBaseline(db, clientId)).toEqual({ none: "no plan was saved before the last check-in" });
    await sheetWrite("sheet.update", at("01T10:00:00"), { planVersion: 7 });
    expect(await highlightBaseline(db, clientId)).toEqual({ none: "plan v7, on the sheet at the last check-in, no longer exists" });
  });

  it("fills in what an old saved plan lacks", async () => {
    await db.insert(schema.planVersions).values({ clientId, version: 1, data: { targets: {} }, createdAt: at("01T10:00:00") });
    await checkIn(at("02T10:00:00"));
    const got = await highlightBaseline(db, clientId);
    expect("plan" in got && got.plan.meals.high).toHaveLength(8);
  });
});
