import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { applyMigrations } from "../../db/migrate-sql";
import * as schema from "../../db/schema";
import { testPg } from "../../db/test-pg";
import { emptyPlan } from "../plan/types";
import { checkCoachingHistoryImport, historyWarnings, parseCoachingHistory, planWithWater, saveCoachingHistory, type HistoryInput } from "./coaching-history";

const days = Array.from({ length: 21 }, (_, i) => ({ date: new Date(Date.UTC(2026, 8, 7 + i)).toISOString().slice(0, 10), week: Math.floor(i / 7) + 1, weightLb: null, steps: null, cardioMin: null }));
const schedule = { timezone: "America/New_York", rules: [{ effectiveFrom: "2026-09-01", days: [3], mainWeekday: 3, perDay: 1, photoGapMinutes: 180, deadlineHour: 12 }] };
const input = (): HistoryInput => ({ phases: [["Build"]], notes: [["Keep this\nexactly"]], log: [[2, 2600, 2, 2100, 5, 0, 0, 9000, 3, 30, "Adjustment"]], water: [[4], [3], []], showDate: [[46387]], days, schedule, readAt: new Date("2026-09-15T02:00:00Z") });

it("maps each sheet block to the app week holding most of its days and places v1 by its original client-local read date", () => {
  const result = parseCoachingHistory(input());
  // Sheet blocks run Monday to Sunday from Sept 7; app weeks run Wednesday to Tuesday, after a two-day week 1 (Sept 7-8).
  // Block 1 (Sept 7-13) shares five days with app week 2 (Sept 9-15), so every block lands one number later.
  expect(result.weeks).toEqual([{ week: 2, phase: "Build", notes: "Keep this\nexactly" }]);
  expect(result).toMatchObject({ datedBlocks: 3, renumbered: 3 });
  expect(result.log[0]).toMatchObject({ fromWeek: 3, position: 76, highCals: 2600, lowDays: 5, steps: 9000, minPerSession: 30, whatChanged: "Adjustment" });
  // Monday Sept 14 is in app week 2 (Sept 9-15), but its sheet block (2) maps to app week 3, where the block's
  // change-log row starts: v1 starts there too, so it is never earlier than a row that was in force when it was read.
  expect(result.effectiveFromWeek).toBe(3);
  expect(result.water).toEqual([4, 3, null]);
  expect(result.showDate).toBe("2026-12-31");
  // 02:00 UTC on Sept 21 is still Sept 20 in New York (block 2, app week 3) but Sept 21 in UTC (block 3, app week 4).
  const late = { ...input(), readAt: new Date("2026-09-21T02:00:00Z") };
  expect(parseCoachingHistory(late).effectiveFromWeek).toBe(3);
  expect(parseCoachingHistory({ ...late, schedule: { ...schedule, timezone: "UTC" } }).effectiveFromWeek).toBe(4);
});

it("keeps every number when the sheet's blocks start on the app's week day, and sends a tied block to the earlier week", () => {
  const monday = { ...schedule, rules: [{ ...schedule.rules[0], days: [1], mainWeekday: 1 }] };
  const aligned = parseCoachingHistory({ ...input(), schedule: monday });
  expect(aligned).toMatchObject({ datedBlocks: 3, renumbered: 0, effectiveFromWeek: 2 });
  expect(aligned.weeks[0].week).toBe(1);
  expect(aligned.log[0].fromWeek).toBe(2);
  // Wednesday weeks again. A four-day block 1 (Sept 7-10) has two days in app week 1 and two in app week 2: a tie,
  // so week 1. Block 2 holds Sept 16-17 only, in app week 3, and is the one block whose number changes.
  const x = input();
  x.days = [...days.slice(0, 4), ...days.slice(9, 11).map((d) => ({ ...d, week: 2 }))];
  x.log = [];
  x.readAt = new Date("2026-09-08T16:00:00Z");
  expect(parseCoachingHistory(x)).toMatchObject({ weeks: [{ week: 1 }], datedBlocks: 2, renumbered: 1, effectiveFromWeek: 1 });
});

it("refuses bad cells without including their contents in errors", () => {
  for (const change of [
    (x: HistoryInput) => { x.log = [[99, "private entry"]]; },
    (x: HistoryInput) => { x.water = [["private entry"]]; },
    (x: HistoryInput) => { x.showDate = [["private entry"]]; },
    (x: HistoryInput) => { x.log = [[1, -2]]; },
    (x: HistoryInput) => { x.days = []; },
  ]) {
    const x = input(); change(x);
    expect(() => parseCoachingHistory(x)).toThrow();
    try { parseCoachingHistory(x); } catch (e) { expect(String(e)).not.toContain("private entry"); }
  }
});

it("refuses merging two annotated sheet blocks into one app week", () => {
  const x = input();
  x.days = [{ ...days[0] }, { ...days[0], date: "2026-09-08", week: 2 }];
  x.phases = [["First"], ["Second"]];
  // The read date must fall inside the two dated days, or the earlier "outside the tracker weeks" refusal fires instead.
  x.readAt = new Date("2026-09-08T16:00:00Z");
  expect(() => parseCoachingHistory(x)).toThrow("same app week");
});

const pg = testPg();
const db = drizzle(pg, { schema });
beforeAll(() => applyMigrations((s) => pg.exec(s)));
afterAll(() => pg.close());

it("saves history, water, show date and v1 week together; refuses repeats and preserves app edits", async () => {
  const [{ id }] = await db.insert(schema.clients).values({ displayName: "Fictional import", timezone: "America/New_York", sheetFileId: "fake-sheet" }).returning();
  await db.insert(schema.planVersions).values({ clientId: id, version: 1, data: emptyPlan() });
  const history = parseCoachingHistory(input());
  await saveCoachingHistory(db, id, "fake-sheet", history);
  expect(await db.select().from(schema.clientWeeks).where(eq(schema.clientWeeks.clientId, id))).toMatchObject([{ week: 2, phase: "Build", notes: "Keep this\nexactly" }]);
  expect(await db.select().from(schema.importedPlanLog).where(eq(schema.importedPlanLog.clientId, id))).toMatchObject([{ fromWeek: 3, position: 76, steps: 9000 }]);
  const [version] = await db.select().from(schema.planVersions).where(eq(schema.planVersions.clientId, id));
  expect(version.effectiveFromWeek).toBe(3);
  expect(version.data).toMatchObject({ targets: { high: { water: 4 }, low: { water: 3 }, refeed: { water: null } } });
  expect((await db.select().from(schema.clients).where(eq(schema.clients.id, id)))[0].showDate).toBe("2026-12-31");
  const audits = await db.select().from(schema.auditLog).where(eq(schema.auditLog.entityId, id));
  expect(audits).toHaveLength(1);
  expect(JSON.stringify(audits[0].meta)).not.toContain("Adjustment");
  await expect(saveCoachingHistory(db, id, "fake-sheet", history)).rejects.toThrow("only plan v1");
  expect(await db.select().from(schema.auditLog).where(eq(schema.auditLog.entityId, id))).toHaveLength(1);
});

it("refuses each kind of existing history on its own, and a second plan version", async () => {
  const history = parseCoachingHistory(input());
  const fresh = async (name: string) => {
    const [{ id }] = await db.insert(schema.clients).values({ displayName: `Fictional refusal: ${name}`, timezone: "America/New_York", sheetFileId: `fake-refusal-${name}` }).returning();
    await db.insert(schema.planVersions).values({ clientId: id, version: 1, data: emptyPlan() });
    return id;
  };
  const cases: [string, (id: string) => Promise<unknown>, string][] = [
    ["earlier import", (id) => db.insert(schema.auditLog).values({ action: "coaching.import", entity: "client", entityId: id, meta: {} }), "Existing coaching history"],
    ["imported log", (id) => db.insert(schema.importedPlanLog).values({ clientId: id, fromWeek: 1, position: 76 }), "Existing coaching history"],
    ["show date", (id) => db.update(schema.clients).set({ showDate: "2027-01-01" }).where(eq(schema.clients.id, id)), "Existing coaching history"],
    ["second version", (id) => db.insert(schema.planVersions).values({ clientId: id, version: 2, data: emptyPlan() }), "only plan v1"],
  ];
  for (const [name, arrange, message] of cases) {
    const id = await fresh(name);
    await arrange(id);
    // The dry run's check names the same refusal as the save, so a dry run that passes is not refused for it later.
    await expect(checkCoachingHistoryImport(db, id, `fake-refusal-${name}`), name).rejects.toThrow(message);
    await expect(saveCoachingHistory(db, id, `fake-refusal-${name}`, history), name).rejects.toThrow(message);
    const versions = await db.select().from(schema.planVersions).where(eq(schema.planVersions.clientId, id));
    expect(versions.every((v) => v.effectiveFromWeek === null), name).toBe(true);
    expect(await db.select().from(schema.clientWeeks).where(eq(schema.clientWeeks.clientId, id)), name).toEqual([]);
  }
});

it("rolls back everything if the audit insert fails", async () => {
  const [{ id }] = await db.insert(schema.clients).values({ displayName: "Fictional rollback", timezone: "America/New_York", sheetFileId: "fake-rollback" }).returning();
  await db.insert(schema.planVersions).values({ clientId: id, version: 1, data: emptyPlan() });
  await pg.exec("CREATE FUNCTION refuse_history_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action = 'coaching.import' THEN RAISE EXCEPTION 'test refusal'; END IF; RETURN NEW; END $$; CREATE TRIGGER refuse_history_audit BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION refuse_history_audit();");
  try {
    await expect(saveCoachingHistory(db, id, "fake-rollback", parseCoachingHistory(input()))).rejects.toThrow();
    expect(await db.select().from(schema.clientWeeks).where(eq(schema.clientWeeks.clientId, id))).toEqual([]);
    expect(await db.select().from(schema.importedPlanLog).where(eq(schema.importedPlanLog.clientId, id))).toEqual([]);
    expect((await db.select().from(schema.planVersions).where(eq(schema.planVersions.clientId, id)))[0].effectiveFromWeek).toBeNull();
    expect((await db.select().from(schema.clients).where(eq(schema.clients.id, id)))[0].showDate).toBeNull();
  } finally { await pg.exec("DROP TRIGGER refuse_history_audit ON audit_log; DROP FUNCTION refuse_history_audit();"); }
});

it("translates block numbers when a schedule change opens an extra app week", () => {
  const x = input();
  x.schedule = { ...schedule, rules: [...schedule.rules, { ...schedule.rules[0], effectiveFrom: "2026-09-14", days: [1], mainWeekday: 1 }] };
  x.phases = [[], ["New phase"]];
  x.notes = [];
  const history = parseCoachingHistory(x);
  expect(history.weeks).toEqual([{ week: 3, phase: "New phase", notes: null }]);
  expect(history.log[0].fromWeek).toBe(3);
  expect(history.effectiveFromWeek).toBe(3);
});

it("imports the last sheet block when a schedule change maps it beyond app week 52", async () => {
  const x = input();
  x.days = Array.from({ length: 364 }, (_, i) => ({ ...days[0], date: new Date(Date.UTC(2026, 8, 7 + i)).toISOString().slice(0, 10), week: Math.floor(i / 7) + 1 }));
  x.schedule = { ...schedule, rules: [...schedule.rules, { ...schedule.rules[0], effectiveFrom: "2026-09-14", days: [1], mainWeekday: 1 }] };
  x.phases = Array.from({ length: 52 }, (_, i) => i === 51 ? ["Final phase"] : []);
  x.notes = [];
  x.log = [[52, ...x.log[0].slice(1)]];
  // Plan v1 was read in the last block, so the row at block 52 does not start after it.
  x.readAt = new Date("2027-09-02T12:00:00Z");
  // The Sept 14 change opens app week 3; sheet block 52 therefore starts in app week 53.
  const history = parseCoachingHistory(x);
  expect(history.weeks).toEqual([{ week: 53, phase: "Final phase", notes: null }]);
  expect(history.log[0].fromWeek).toBe(53);
  const [{ id }] = await db.insert(schema.clients).values({ displayName: "Fictional long history", timezone: "America/New_York", sheetFileId: "fake-long-history" }).returning();
  await db.insert(schema.planVersions).values({ clientId: id, version: 1, data: emptyPlan() });
  await saveCoachingHistory(db, id, "fake-long-history", history);
  expect(await db.select().from(schema.clientWeeks).where(eq(schema.clientWeeks.clientId, id))).toMatchObject([{ week: 53, phase: "Final phase" }]);
  expect(await db.select().from(schema.importedPlanLog).where(eq(schema.importedPlanLog.clientId, id))).toMatchObject([{ fromWeek: 53, position: 76 }]);
});

it("refuses a changed sheet and existing app notes without changing v1", async () => {
  const [{ id }] = await db.insert(schema.clients).values({ displayName: "Fictional conflict", timezone: "UTC", sheetFileId: "fake-current" }).returning();
  await db.insert(schema.planVersions).values({ clientId: id, version: 1, data: emptyPlan() });
  const history = parseCoachingHistory(input());
  await expect(checkCoachingHistoryImport(db, id, "fake-old")).rejects.toThrow("linked sheet changed");
  expect((await checkCoachingHistoryImport(db, id, "fake-current")).version.version).toBe(1);
  await expect(saveCoachingHistory(db, id, "fake-old", history)).rejects.toThrow("linked sheet changed");
  await db.insert(schema.clientWeeks).values({ clientId: id, week: 1, notes: "App correction" });
  await expect(saveCoachingHistory(db, id, "fake-current", history)).rejects.toThrow("Existing coaching history");
  expect((await db.select().from(schema.clientWeeks).where(eq(schema.clientWeeks.clientId, id)))[0].notes).toBe("App correction");
  expect((await db.select().from(schema.planVersions).where(eq(schema.planVersions.clientId, id)))[0].effectiveFromWeek).toBeNull();
});

it("preserves notes beginning with # while refusing actual sheet error values", () => {
  const x = input();
  x.notes = [["#1 priority: sleep"]];
  expect(parseCoachingHistory(x).weeks[0].notes).toBe("#1 priority: sleep");
  x.notes = [["#REF!"]];
  expect(() => parseCoachingHistory(x)).toThrow();
});

it("refuses a change log that starts a plan after the week plan v1 was read, naming the rows and no content", () => {
  const x = input();
  // v1 was read on Sept 14, in sheet block 2; rows that start in block 3 came after it.
  x.log = [[2, 2600, 2, 2100, 5, 0, 0, 9000, 3, 30, "Adjustment"], [], [3, 2500, 2, 2000, 5, 0, 0, 9500, 3, 30, "private later change"], [3]];
  let message = "";
  try { parseCoachingHistory(x); } catch (e) { message = (e as Error).message; }
  expect(message).toBe("Coaching!A78, A79: the change log starts a plan after the week plan v1 was read (app week 3), so the sheet has moved on since. Import refused.");
  // A row of the block v1 was read in is kept, though it maps to app week 3 and the read date is in app week 2:
  // v1 starts in app week 3 with it and wins the tie.
  x.log = x.log.slice(0, 1);
  expect(parseCoachingHistory(x).log).toHaveLength(1);
});

it("warns, by row and field name only, when the change-log row in force differs from plan v1", () => {
  const history = parseCoachingHistory({ ...input(), log: [[1, 2600, 2, 2100, 5, 0, 0, 8000, 2, 20, "Start"], [2, 2600, 2, 2100, 5, 0, 0, 9000, 3, 33.3, "Adjustment"]] });
  const v1 = (cardio: Partial<ReturnType<typeof emptyPlan>["cardio"]>) => ({ ...emptyPlan(), cardio: { ...emptyPlan().cardio, stepGoal: 9000, sessionsPerWeek: 3, weeklyMinutes: 100, minutesPerSession: 33.3, ...cardio } });
  // 3 x 33.3 is 99.9 in the log and 100 in the plan: the sheet's one-decimal rounding is not a difference.
  expect(historyWarnings(history, v1({}))).toEqual([]);
  expect(historyWarnings(history, v1({ stepGoal: 10000, weeklyMinutes: 120 }))).toEqual([
    "Coaching!A77: the change-log row in force when plan v1 was read differs from plan v1 in steps, weekly cardio minutes. Plan v1 wins from app week 3 on; check the sheet did not change after v1 was read.",
  ]);
  // An unset goal in the plan (0) against a set one in the log is a difference; with no row in force there is nothing to compare.
  expect(historyWarnings(history, v1({ sessionsPerWeek: 0 }))[0]).toContain("differs from plan v1 in cardio sessions.");
  expect(historyWarnings({ ...history, log: [] }, v1({ stepGoal: 1 }))).toEqual([]);
  // Just past the rounding slack (0.05 a session, 0.15 here) is a difference.
  expect(historyWarnings(history, v1({ weeklyMinutes: 100.1 }))[0]).toContain("differs from plan v1 in weekly cardio minutes.");
  // Two rows starting the same week: the later one is in force, so its address is the one named.
  const tied = parseCoachingHistory({ ...input(), log: [[2, 2600, 2, 2100, 5, 0, 0, 8000, 3, 33.3, "First"], [2, 2600, 2, 2100, 5, 0, 0, 9000, 3, 33.3, "Second"]] });
  expect(historyWarnings(tied, v1({}))).toEqual([]);
  expect(historyWarnings(tied, v1({ stepGoal: 8000 }))[0]).toMatch(/^Coaching!A77: .* in steps\./);
});

it("stores phase and notes as the app's own form would, and refuses over-long text and water by address only", () => {
  const x = input();
  x.phases = [["  Build \t phase\n one  "], ["   "]];
  x.notes = [["  Line one\n  line two \n"], [" \n "]];
  // Block 2 holds only white space, so it is not an annotated week at all.
  expect(parseCoachingHistory(x).weeks).toEqual([{ week: 2, phase: "Build phase one", notes: "Line one\n  line two" }]);
  x.phases = [[" "], []];
  expect(parseCoachingHistory(x).weeks).toEqual([{ week: 2, phase: null, notes: "Line one\n  line two" }]);

  const refused = (change: (x: HistoryInput) => void) => {
    const y = input(); change(y);
    try { parseCoachingHistory(y); } catch (e) { return String(e); }
    return "not refused";
  };
  // At the limit after trimming is fine; one over is refused, and the message never holds the text.
  expect(refused((y) => { y.phases = [[` ${"p".repeat(60)} `]]; y.notes = [[`${"n".repeat(2000)}\n`]]; y.water = [[20000]]; })).toBe("not refused");
  const phase = refused((y) => { y.phases = [["private ".repeat(8)]]; });
  expect(phase).toContain("Coaching!D18: longer than the app's 60 characters");
  expect(phase).not.toContain("private");
  const note = refused((y) => { y.notes = [[], ["private ".repeat(251)]]; });
  expect(note).toContain("Coaching!T19: longer than the app's 2000 characters");
  expect(note).not.toContain("private");
  expect(refused((y) => { y.water = [[4], [20000.5]]; })).toContain("Coaching!J6: above the app's maximum of 20000");
});

it("sets only the water the sheet holds and leaves the rest of plan v1's stored data as it is", async () => {
  // An older stored shape: no meals, an extra key, and a water target already read with the plan.
  const stored = { mode: "meals", legacy: { kept: true }, targets: { high: { protein: 200, water: 5 }, low: { protein: 180, water: 2.5 }, refeed: { protein: 150 } } };
  const copy = structuredClone(stored);
  expect(planWithWater(stored, [null, null, null])).toBe(stored);
  expect(planWithWater(stored, [4, null, 3])).toEqual({ ...copy, targets: { high: { protein: 200, water: 4 }, low: { protein: 180, water: 2.5 }, refeed: { protein: 150, water: 3 } } });
  expect(stored).toEqual(copy);
  // A day type with no stored targets gets only the water; reading the plan fills the rest.
  expect(planWithWater({ targets: { high: {} } }, [4, 3, null])).toEqual({ targets: { high: { water: 4 }, low: { water: 3 } } });
  expect(planWithWater({}, [null, null, 1])).toEqual({ targets: { refeed: { water: 1 } } });
  expect(() => planWithWater(null, [null, null, 1])).toThrow("no plan data");

  const [{ id }] = await db.insert(schema.clients).values({ displayName: "Fictional water", timezone: "America/New_York", sheetFileId: "fake-water" }).returning();
  await db.insert(schema.planVersions).values({ clientId: id, version: 1, data: stored });
  await saveCoachingHistory(db, id, "fake-water", parseCoachingHistory({ ...input(), water: [[], [3], []] }));
  const [version] = await db.select().from(schema.planVersions).where(eq(schema.planVersions.clientId, id));
  expect(version.data).toEqual({ ...copy, targets: { ...copy.targets, low: { protein: 180, water: 3 } } });
  expect(version.effectiveFromWeek).toBe(3);
});
