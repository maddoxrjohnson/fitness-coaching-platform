import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "../../db/schema";
import { applyMigrations } from "../../db/migrate-sql";
import { testPg } from "../../db/test-pg";
import { listClientWeeks, listImportedLog, saveClientWeek } from "./client-weeks";
import { setShowDate } from "./show-date";

const GONE = "00000000-0000-4000-8000-000000000009";

describe("client weeks and show date", () => {
  const pg = testPg();
  const db = drizzle(pg, { schema });
  let id: string;

  beforeAll(async () => {
    await applyMigrations((s) => pg.exec(s));
    [{ id }] = await db.insert(schema.clients).values({ displayName: "Fake Client", timezone: "America/New_York" }).returning({ id: schema.clients.id });
  });
  afterAll(() => pg.close());

  const audits = (action: string) => db.select().from(schema.auditLog).where(eq(schema.auditLog.action, action));

  it("saves, updates and clears a week's phase and notes, auditing only real changes without the text", async () => {
    expect(await saveClientWeek(db, id, { week: "3", phase: "  Cut  ", notes: "Felt flat midweek" })).toEqual({ ok: true, changed: true });
    expect(await saveClientWeek(db, id, { week: 3, phase: "Cut", notes: "Felt flat midweek" })).toEqual({ ok: true, changed: false });
    expect(await saveClientWeek(db, id, { week: 3, phase: "Peak week", notes: "" })).toEqual({ ok: true, changed: true });
    expect(await listClientWeeks(db, id)).toEqual([{ week: 3, phase: "Peak week", notes: null }]);
    const rows = await audits("client.week");
    expect(rows.map((r) => r.meta)).toEqual([
      { week: 3, hasPhase: true, hasNotes: true },
      { week: 3, hasPhase: true, hasNotes: false },
    ]);
    expect(JSON.stringify(rows)).not.toContain("Peak");
  });

  it("takes app weeks past the sheet's 52", async () => {
    expect(await saveClientWeek(db, id, { week: 60, phase: "Off season", notes: "" })).toEqual({ ok: true, changed: true });
  });

  it("refuses a week out of range, text too long and a missing client", async () => {
    expect(await saveClientWeek(db, id, { week: 0, phase: "", notes: "" })).toMatchObject({ ok: false });
    expect(await saveClientWeek(db, id, { week: 1.5, phase: "", notes: "" })).toMatchObject({ ok: false });
    expect(await saveClientWeek(db, id, { week: 1, phase: "x".repeat(61), notes: "" })).toMatchObject({ ok: false, errors: { phase: expect.any(String) } });
    expect(await saveClientWeek(db, GONE, { week: 1, phase: "Cut", notes: "" })).toEqual({ ok: false, message: "That client no longer exists." });
  });

  it("lists imported change-log rows newest first", async () => {
    await db.insert(schema.importedPlanLog).values([
      { clientId: id, fromWeek: 1, position: 1, highCals: 2600, whatChanged: "Start" },
      { clientId: id, fromWeek: 5, position: 2, lowCals: 1900, whatChanged: "Dropped carbs" },
    ]);
    expect((await listImportedLog(db, id)).map((r) => r.fromWeek)).toEqual([5, 1]);
  });

  it("sets and clears the show date, refusing a date that does not exist", async () => {
    expect(await setShowDate(db, id, "2027-05-02")).toEqual({ ok: true, changed: true, set: true });
    expect(await setShowDate(db, id, "2027-05-02")).toEqual({ ok: true, changed: false, set: true });
    expect(await setShowDate(db, id, "2027-02-30")).toMatchObject({ ok: false, errors: { showDate: expect.any(String) } });
    expect(await setShowDate(db, id, "0027-05-02")).toMatchObject({ ok: false, errors: { showDate: expect.any(String) } });
    expect(await setShowDate(db, id, "")).toEqual({ ok: true, changed: true, set: false });
    expect(await setShowDate(db, GONE, "2027-05-02")).toEqual({ ok: false, message: "That client no longer exists." });
    expect((await audits("client.show_date")).map((r) => r.meta)).toEqual([
      { hadDate: false, hasDate: true },
      { hadDate: true, hasDate: false },
    ]);
  });
});
