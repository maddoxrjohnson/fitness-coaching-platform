import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../../db/migrate-sql";
import * as schema from "../../db/schema";
import { testPg } from "../../db/test-pg";
import { emptyPlan } from "../plan/types";
import { FINISH_BRING_IN_FIRST, bringInState, isSheetConverted, planSaveBlocked } from "./state";

// All data here is made up.

let db: ReturnType<typeof drizzle<typeof schema>>;
let clientId: string;

beforeEach(async () => {
  const pg = testPg();
  await applyMigrations((s) => pg.exec(s));
  db = drizzle(pg, { schema });
  [{ id: clientId }] = await db.insert(schema.clients).values({ displayName: "Sam Fiction", timezone: "America/New_York" }).returning({ id: schema.clients.id });
  return async () => {
    await pg.close();
  };
});

const day = (d: number) => new Date(Date.UTC(2026, 11, d, 12));
const audit = (action: string, at: Date, entityId = clientId) => db.insert(schema.auditLog).values({ action, entity: "client", entityId, at, meta: {} });
const version = (n: number, at: Date, managed: Partial<Record<"training" | "supplements" | "dayNotes" | "dashboard" | "standardTexts", boolean>> = {}) => {
  const p = emptyPlan();
  for (const [part, on] of Object.entries(managed)) p[part as keyof typeof managed].managed = on;
  return db.insert(schema.planVersions).values({ clientId, version: n, data: p, createdAt: at });
};

describe("bringInState", () => {
  it("has nothing done for a new client, and null for no such client", async () => {
    expect(await bringInState(db, clientId)).toEqual({
      sheetLinked: { done: false, at: null },
      planRead: { done: false, at: null },
      historyImported: { done: false, at: null },
      converted: { done: false, at: null, sheetPlanVersion: null },
      parts: { training: { done: false, at: null }, supplements: { done: false, at: null }, dayNotes: { done: false, at: null }, dashboard: { done: false, at: null }, standardTexts: { done: false, at: null } },
    });
    expect(await bringInState(db, "00000000-0000-4000-8000-000000000000")).toBeNull();
    expect(await bringInState(db, "not-an-id")).toBeNull();
  });

  it("dates each step from its audit row or plan version, and a managed part from the start of its run", async () => {
    await db.update(schema.clients).set({ sheetFileId: "client-file-1", sheetPlanVersion: 3 }).where(eq(schema.clients.id, clientId));
    await audit("sheet.link", day(1));
    await audit("sheet.link", day(2));
    await version(1, day(3));
    await audit("coaching.import", day(4));
    await audit("sheet.convert", day(5));
    // Supplements managed from v2 on; training managed in v2, off in v3 and on again in v4; day notes only in v2.
    await version(2, day(6), { supplements: true, training: true, dayNotes: true });
    await version(3, day(7), { supplements: true });
    await version(4, day(8), { supplements: true, training: true });
    // Another client's rows count for nothing here.
    const [{ id: other }] = await db.insert(schema.clients).values({ displayName: "Other Fiction", timezone: "UTC" }).returning({ id: schema.clients.id });
    await audit("coaching.import", day(9), other);

    expect(await bringInState(db, clientId)).toEqual({
      sheetLinked: { done: true, at: day(2) },
      planRead: { done: true, at: day(3) },
      historyImported: { done: true, at: day(4) },
      converted: { done: true, at: day(5), sheetPlanVersion: 3 },
      parts: {
        training: { done: true, at: day(8) },
        supplements: { done: true, at: day(6) },
        dayNotes: { done: false, at: null },
        dashboard: { done: false, at: null },
        standardTexts: { done: false, at: null },
      },
    });
    expect((await bringInState(db, other))?.historyImported).toEqual({ done: true, at: day(9) });
  });

  it("counts a sheet as converted, undated, when a written plan version is recorded without the conversion's audit row", async () => {
    // A conversion whose recording failed after Google applied it, then recorded by Update sheet.
    await db.update(schema.clients).set({ sheetFileId: "client-file-1", sheetPlanVersion: 2 }).where(eq(schema.clients.id, clientId));
    expect((await bringInState(db, clientId))?.converted).toEqual({ done: true, at: null, sheetPlanVersion: 2 });
  });

  it("does not count a conversion of a sheet linked before the one linked now", async () => {
    await db.update(schema.clients).set({ sheetFileId: "client-file-2" }).where(eq(schema.clients.id, clientId));
    await audit("sheet.link", day(1));
    await audit("sheet.convert", day(2));
    await audit("sheet.link", day(3));
    expect((await bringInState(db, clientId))?.converted).toEqual({ done: false, at: null, sheetPlanVersion: null });
    await audit("sheet.convert", day(4));
    expect((await bringInState(db, clientId))?.converted).toEqual({ done: true, at: day(4), sheetPlanVersion: null });
  });

  it("counts a sheet linked without an audit row as linked, undated", async () => {
    await db.update(schema.clients).set({ sheetFileId: "client-file-1" }).where(eq(schema.clients.id, clientId));
    expect((await bringInState(db, clientId))?.sheetLinked).toEqual({ done: true, at: null });
  });
});

describe("planSaveBlocked", () => {
  it("refuses a plan save between the plan read and the history import of a linked, unconverted sheet", async () => {
    // No linked sheet: a client made in the app, whose plan is edited freely.
    await version(1, day(1));
    expect(await planSaveBlocked(db, clientId)).toBeNull();

    await db.update(schema.clients).set({ sheetFileId: "client-file-1" }).where(eq(schema.clients.id, clientId));
    expect(await planSaveBlocked(db, clientId)).toBe(FINISH_BRING_IN_FIRST);

    // Once the history is imported, or the sheet is converted (recorded as written), the plan may change.
    await audit("coaching.import", day(2));
    expect(await planSaveBlocked(db, clientId)).toBeNull();
    await db.delete(schema.auditLog);
    await db.update(schema.clients).set({ sheetPlanVersion: 1 }).where(eq(schema.clients.id, clientId));
    expect(await planSaveBlocked(db, clientId)).toBeNull();
  });

  it("lets a linked client with no plan yet, and no such client, through", async () => {
    await db.update(schema.clients).set({ sheetFileId: "client-file-1" }).where(eq(schema.clients.id, clientId));
    expect(await planSaveBlocked(db, clientId)).toBeNull();
    expect(await planSaveBlocked(db, "00000000-0000-4000-8000-000000000000")).toBeNull();
  });
});

describe("isSheetConverted", () => {
  const agrees = async () => {
    const converted = await isSheetConverted(db, clientId);
    expect(converted).toBe((await bringInState(db, clientId))!.converted.done);
    return converted;
  };

  it("agrees with bringInState through linking, converting, relinking and a recorded sheet version", async () => {
    expect(await agrees()).toBe(false);
    await db.update(schema.clients).set({ sheetFileId: "client-file-1" }).where(eq(schema.clients.id, clientId));
    await audit("sheet.link", day(1));
    expect(await agrees()).toBe(false);
    await audit("sheet.convert", day(2));
    expect(await agrees()).toBe(true);
    // Relinked after the conversion: it starts over.
    await audit("sheet.link", day(3));
    expect(await agrees()).toBe(false);
    // Another client's conversion does not count.
    await audit("sheet.convert", day(4), "00000000-0000-4000-8000-000000000009");
    expect(await agrees()).toBe(false);
    await db.update(schema.clients).set({ sheetPlanVersion: 2 }).where(eq(schema.clients.id, clientId));
    expect(await agrees()).toBe(true);
  });

  it("is false for no such client and a bad id", async () => {
    expect(await isSheetConverted(db, "00000000-0000-4000-8000-000000000009")).toBe(false);
    expect(await isSheetConverted(db, "not-an-id")).toBe(false);
  });
});
