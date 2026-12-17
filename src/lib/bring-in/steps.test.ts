import { and, desc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../../db/migrate-sql";
import * as schema from "../../db/schema";
import { seedDemo } from "../../db/seed-demo";
import { testPg } from "../../db/test-pg";
import { getSeasoningBlocks, listFoods } from "../dashboard/queries";
import { DEMO_NOW } from "../demo";
import { seasoningSetOf } from "../foodbank/seasoning";
import { buildFoodBank } from "../nutrition/calc";
import { DIETS, type DietKey, MAX_KEY_DATES, MAX_MEALS, type Plan, emptyPlan, withDefaults } from "../plan/types";
import { CLIENT_TABS } from "../sheets/client-file";
import { TARGET_ROW, planToCoachingCells } from "../sheets/coaching-cells";
import type { ConversionBackup } from "../sheets/convert-apply";
import { DASHBOARD_TAB, keyDateCell, planToDashboardCells } from "../sheets/dashboard-cells";
import { planToDayNotesCells } from "../sheets/day-notes-cells";
import { DAY_TAB, intraRow, mealFirstRow, planToDayTabCells } from "../sheets/day-tab-cells";
import { DAILY_TRACKER_TAB, planToStandardTextsCells } from "../sheets/standard-texts-cells";
import { TRAINING_TAB, planToTrainingTab } from "../sheets/training-cells";
import type { GoogleApi } from "../sheets/google-api-type";
import { GoogleTokenExpired } from "../sheets/google-api";
import { dayTabLabels, expectedDayTabValues, planReadRanges, planTabLabels } from "../sheets/sheet-plan-read";
import type { SheetReadCell } from "../sheets/sheet-read";
import { COACHING_TAB, FOOD_MENU_TAB, cellIndex } from "../sheets/sheet-write";
import { SUPPLEMENTS_TAB, planToSupplementsTab } from "../sheets/supplement-cells";
import { type FakeSheetFile, applyBatchUpdate, copyFakeFile, fakeFileMeta, fakeHandBuiltFile, readFakeFile, readRowVisibility, rowKey } from "../sheets/test-grid";
import { TRACKER_RANGE } from "../sheets/tracker";
import type { SheetPart } from "./state";
import { type StepMode, convertApply, convertCheck, convertTrialCopy, importHistory, readPart, readPlan } from "./steps";

// All data here is made up.

let db: ReturnType<typeof drizzle<typeof schema>>;
/** A seeded demo client with a saved plan, linked to FILE by the conversion tests. */
let plannedId: string;
/** A new client with no plan, linked to SHEET. */
let newId: string;

const FILE = "client-file-1";
const SHEET = "client-file-2";
const SHEETS = "https://sheets.googleapis.com/v4/spreadsheets";

beforeEach(async () => {
  const pg = testPg();
  await applyMigrations((s) => pg.exec(s));
  db = drizzle(pg, { schema });
  await seedDemo(db);
  const planned = new Set((await db.select().from(schema.planVersions)).map((p) => p.clientId));
  plannedId = (await db.select().from(schema.clients)).find((c) => planned.has(c.id))!.id;
  [{ id: newId }] = await db.insert(schema.clients).values({ displayName: "Sam Fiction", timezone: "America/New_York", sheetFileId: SHEET }).returning({ id: schema.clients.id });
  return async () => {
    await pg.close();
  };
});

/** Google must not be asked: the step refuses on the database first. */
const noGoogle = async (): Promise<GoogleApi> => {
  throw new Error("signed in to Google");
};

const versions = (clientId: string) => db.select().from(schema.planVersions).where(eq(schema.planVersions.clientId, clientId)).orderBy(desc(schema.planVersions.version));
const audits = (action: string) => db.select().from(schema.auditLog).where(eq(schema.auditLog.action, action));

/** A Sheets-style grid from cells keyed by A1. */
function toGrid(cells: Record<string, unknown>): unknown[][] {
  const grid: unknown[][] = [];
  for (const [a1, v] of Object.entries(cells)) {
    const { row, column } = cellIndex(a1);
    (grid[row] ??= [])[column] = v;
  }
  return Array.from(grid, (r) => Array.from(r ?? [], (v) => v ?? ""));
}

/** A plan on the demo food bank and TSP table, with no part managed by the app. */
function readablePlan(): Plan {
  const p = emptyPlan();
  for (const d of DIETS) Object.assign(p.targets[d], { meals: 3, protein: 180, carbs: 220, fat: 60, fiber: 30, sodiumMg: 3000, potassiumMg: 3500 });
  p.meals.high[0].carb1 = { food: "White rice (cooked)", amount: 150 };
  p.meals.high[0].protein1 = { food: "Chicken breast (cooked)", amount: 170 };
  p.meals.high[0].salt = "1/4 tsp";
  p.meals.low[1].protein1 = { food: "Whole egg", amount: 3 };
  p.rotation.mon = { diet: "high", training: "train" };
  p.cardio = { weeklyMinutes: 120, sessionsPerWeek: 4, minutesPerSession: 30, stepGoal: 9000, notes: "Walk after dinner" };
  return p;
}

/** The four plan grids a hand-built sheet for `plan` reads back as: labels, inputs and the template's computed values. */
async function planGrids(plan: Plan, edit: Record<string, unknown> = {}): Promise<unknown[][][]> {
  const bank = buildFoodBank(await listFoods(db));
  const seasoning = seasoningSetOf(await getSeasoningBlocks(db));
  const water = Object.fromEntries(DIETS.flatMap((d) => (plan.targets[d].water === null ? [] : [[`J${TARGET_ROW[d]}`, plan.targets[d].water]])));
  const planGrid = toGrid({ ...planTabLabels(), ...planToCoachingCells(plan), ...water, B11: plan.cardio.minutesPerSession, ...edit });
  const days = DIETS.map((d: DietKey) => {
    const inputs = Object.fromEntries(Object.entries(planToDayTabCells(plan, d, bank, seasoning)).filter(([a1]) => /^[CDP]\d/.test(a1)));
    return toGrid({ ...dayTabLabels(), ...inputs, ...expectedDayTabValues(plan, d, bank, seasoning) });
  });
  return [planGrid, ...days];
}

/** A fake Google holding one sheet's value ranges (by range) and part reads (the `spreadsheets.get` with a field mask). */
function fakeSheet(opts: { tabs?: string[]; ranges?: Record<string, unknown[][]>; get?: (url: string) => unknown }) {
  const calls: { method: string; url: string }[] = [];
  const api: GoogleApi = async (method, url) => {
    calls.push({ method, url });
    if (method !== "GET" || !url.startsWith(`${SHEETS}/${SHEET}`)) throw new Error(`fake: unexpected ${method} ${url}`);
    if (url.includes("fields=sheets.properties(title,hidden)")) return { sheets: (opts.tabs ?? [COACHING_TAB, ...DIETS.map((d) => DAY_TAB[d])]).map((title) => ({ properties: { title } })) };
    if (url.includes("/values:batchGet?")) return { valueRanges: new URL(url).searchParams.getAll("ranges").map((r) => ({ range: r, values: opts.ranges?.[r] ?? [] })) };
    if (opts.get) return opts.get(url);
    throw new Error(`fake: unexpected ${url}`);
  };
  return { api, calls, connect: async () => api };
}

const planRanges = (grids: unknown[][][]) => Object.fromEntries(planReadRanges(COACHING_TAB).map((r, i) => [r, grids[i]]));

describe("readPlan", () => {
  it("checks without writing, saves plan v1 after checking again, and then refuses a second save", async () => {
    const fake = fakeSheet({ ranges: planRanges(await planGrids(readablePlan())) });
    const check = await readPlan(db, fake.connect, newId, "check");
    expect(check, check.lines.join("\n")).toMatchObject({ ok: true, problems: [], message: "Save would save this as plan version 1. Nothing was written." });
    expect(check.counts).toMatchObject({ layoutDiffers: 0, readProblems: 0, validationErrors: 0, differ: 0 });
    expect(check.lines).toContain("validation: the plan is valid for the app (food bank and TSP table)");
    expect(await versions(newId)).toEqual([]);
    expect(fake.calls.every((c) => c.method === "GET")).toBe(true);

    const saved = await readPlan(db, fake.connect, newId, "save");
    expect(saved).toMatchObject({ ok: true, message: "Saved as plan version 1; the sheet was not written.", counts: { version: 1 } });
    const [v1] = await versions(newId);
    expect(withDefaults(v1.data)).toEqual(readablePlan());
    expect(JSON.stringify(saved)).not.toContain("Sam Fiction");

    expect(await readPlan(db, noGoogle, newId, "save")).toMatchObject({ ok: false, message: "The plan is already read: this client has a saved plan." });
    expect(await versions(newId)).toHaveLength(1);
  });

  it("counts a fully blank Veg row once, in the notes, not again as a differing cell", async () => {
    const grids = await planGrids(readablePlan());
    const vegRow = mealFirstRow(1) + 7;
    const low = grids[1 + DIETS.indexOf("low")];
    for (const col of ["C", "E"]) { const { row, column } = cellIndex(`${col}${vegRow}`); low[row][column] = ""; }
    const check = await readPlan(db, fakeSheet({ ranges: planRanges(grids) }).connect, newId, "check");
    expect(check, check.lines.join("\n")).toMatchObject({ ok: true, counts: { notes: 1, differ: 0, blankVegUnits: 1 } });
    expect(check.warnings).toEqual([expect.stringMatching(/^Low Day: 1 empty Veg row/)]);
    expect(check.lines.find((l) => l.startsWith("compare: "))).toMatch(/, 0 differ \(besides 1 blank Veg unit cell\(s\), which the app fills with "g"\)$/);
  });

  it("saves plan v1 once when two saves run at once, refusing the other", async () => {
    const fake = fakeSheet({ ranges: planRanges(await planGrids(readablePlan())) });
    const both = await Promise.all([readPlan(db, fake.connect, newId, "save"), readPlan(db, fake.connect, newId, "save")]);
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    expect(both.find((r) => !r.ok)).toMatchObject({ message: expect.stringMatching(/^Not saved: /) });
    expect(await versions(newId)).toHaveLength(1);
  });

  it("refuses a changed label, and a save when the sheet changed after its check", async () => {
    const good = await planGrids(readablePlan());
    const ranges = planRanges(good);
    const fake = fakeSheet({ ranges });
    expect(await readPlan(db, fake.connect, newId, "check")).toMatchObject({ ok: true });
    // Between the check and the save a computed cell is typed over and a label changed.
    Object.assign(ranges, planRanges(await planGrids(readablePlan(), { A4: "Days" })));
    const saved = await readPlan(db, fake.connect, newId, "save");
    expect(saved).toMatchObject({ ok: false, problems: ["Coaching!A4"], counts: { layoutDiffers: 1 } });
    expect(saved.message).toMatch(/layout differs.*Nothing was written/);
    expect(await versions(newId)).toEqual([]);
  });

  it("refuses without signing in to Google when there is no linked sheet or no client", async () => {
    await db.update(schema.clients).set({ sheetFileId: null }).where(eq(schema.clients.id, newId));
    expect(await readPlan(db, noGoogle, newId, "check")).toMatchObject({ ok: false, message: "This client has no linked sheet." });
    expect(await readPlan(db, noGoogle, "not-an-id", "save")).toMatchObject({ ok: false, message: "That client no longer exists.", problems: ["That client no longer exists."] });
  });

  it("lets an expired Google connection reach the caller as itself", async () => {
    const expired = async (): Promise<GoogleApi> => {
      throw new GoogleTokenExpired("db");
    };
    await expect(readPlan(db, expired, newId, "check")).rejects.toBeInstanceOf(GoogleTokenExpired);
  });
});

const serial = (iso: string) => (Date.parse(`${iso}T00:00:00Z`) - Date.UTC(1899, 11, 30)) / 86_400_000;
const HISTORY_HEADERS = ["From wk", "High cals", "High days", "Low cals", "Low days", "Refeed cals", "Refeed days", "Steps", "Cardio sessions", "Min / session", "What changed"];

/** The history ranges of a sheet tracked for three weeks from Monday 7 Sept 2026, with one note and one change-log row. */
function historyRanges(): Record<string, unknown[][]> {
  const tracker: unknown[][] = [["", "", "Bodyweight", "Steps", "", "", "", "Cardio (min)"]];
  for (let week = 1; week <= 3; week++) {
    for (let day = 0; day < 7; day++) tracker[1 + 8 * (week - 1) + day] = [day === 0 ? `Week ${week}` : "", serial(new Date(Date.UTC(2026, 8, 7 + 7 * (week - 1) + day)).toISOString().slice(0, 10)), 180];
    tracker[8 * week] = ["Weekly Average"];
  }
  return {
    "'Coaching'!D18:D69": [["Build"]],
    "'Coaching'!T18:T69": [["Felt fine"]],
    "'Coaching'!A76:K95": [[2, 2600, 2, 2100, 5, 0, 0, 9000, 4, 30, "Adjustment"]],
    "'Coaching'!J5:J7": [[4], [3], []],
    "'Coaching'!R11": [],
    "'Coaching'!A74:K74": [HISTORY_HEADERS],
    [TRACKER_RANGE]: tracker,
  };
}

describe("importHistory", () => {
  beforeEach(async () => {
    await db.insert(schema.planVersions).values({ clientId: newId, version: 1, data: readablePlan(), createdAt: new Date("2026-09-15T16:00:00Z") });
    await db.insert(schema.checkinSchedules).values({ clientId: newId, effectiveFrom: "2026-09-01", days: [3], mainWeekday: 3 });
  });

  it("checks without writing, then saves the history in one transaction and refuses a repeat", async () => {
    const fake = fakeSheet({ ranges: historyRanges() });
    const check = await importHistory(db, fake.connect, newId, "check");
    expect(check, check.message).toMatchObject({ ok: true, message: "Dry run: nothing was written.", counts: { weeks: 1, logRows: 1, waterTargets: 2, datedBlocks: 3 } });
    expect(check.lines[0]).toBe("History: 1 annotated weeks; 1 change-log rows; 2 water targets; show date empty.");
    expect(await audits("coaching.import")).toEqual([]);

    const saved = await importHistory(db, fake.connect, newId, "save");
    expect(saved).toMatchObject({ ok: true, message: expect.stringMatching(/^Saved in one DB transaction\. The sheet was not written\./) });
    expect(await audits("coaching.import")).toHaveLength(1);
    expect(await db.select().from(schema.clientWeeks).where(eq(schema.clientWeeks.clientId, newId))).toHaveLength(1);
    const [v1] = await versions(newId);
    expect(v1.effectiveFromWeek).toBe(check.counts.effectiveFromWeek);

    const again = await importHistory(db, fake.connect, newId, "save");
    expect(again).toMatchObject({ ok: false, message: "Import requires only plan v1, with no effective week yet." });
  });

  it("refuses a save when the sheet changed after its check, and before Google when there is history already", async () => {
    const ranges = historyRanges();
    const fake = fakeSheet({ ranges });
    expect(await importHistory(db, fake.connect, newId, "check")).toMatchObject({ ok: true });
    ranges["'Coaching'!A74:K74"] = [["From week", ...HISTORY_HEADERS.slice(1)]];
    expect(await importHistory(db, fake.connect, newId, "save")).toMatchObject({ ok: false, problems: ["Coaching!A74:K74: change-log headings differ; import refused."] });
    expect(await audits("coaching.import")).toEqual([]);

    await db.update(schema.clients).set({ showDate: "2027-05-01" }).where(eq(schema.clients.id, newId));
    expect(await importHistory(db, noGoogle, newId, "check")).toMatchObject({ ok: false, message: "Existing coaching history or show date: nothing was imported." });
  });

  it("refuses out of turn: before the plan is read, and once the sheet is converted", async () => {
    await db.update(schema.clients).set({ sheetPlanVersion: 1 }).where(eq(schema.clients.id, newId));
    expect(await importHistory(db, noGoogle, newId, "save")).toMatchObject({ ok: false, message: "The sheet is already converted, so there is no Coaching tab to import the history from." });
    await db.delete(schema.planVersions).where(eq(schema.planVersions.clientId, newId));
    await db.update(schema.clients).set({ sheetPlanVersion: null }).where(eq(schema.clients.id, newId));
    expect(await importHistory(db, noGoogle, newId, "check")).toMatchObject({ ok: false, message: "Read the plan first: the history import adds to plan v1." });
  });

  it("says the Google read failed without its details", async () => {
    const failing: GoogleApi = async () => {
      throw new Error(`GET ${SHEET} -> 500`);
    };
    const result = await importHistory(db, async () => failing, newId, "check");
    expect(result).toMatchObject({ ok: false, message: "Google history read failed. Check Google sign-in and the Coaching tab; no sheet or DB writes were made." });
  });
});

type DriveFake = { file?: FakeSheetFile; permissions?: unknown[]; afterBatch?: (file: FakeSheetFile) => void };

/**
 * A fake Google holding the client's hand-built file as FILE and each copy made of it ("copy1", ...), as
 * convert-apply.test.ts's fakes do: metadata and values reads, row visibility, an all-or-nothing batchUpdate, Drive
 * copies with their permissions and deletion, and the prepared template's parent folder.
 */
function fakeDrive(opts: DriveFake = {}) {
  const files = new Map<string, FakeSheetFile>([[FILE, opts.file ?? fakeHandBuiltFile()]]);
  const calls: { method: string; url: string }[] = [];
  const api: GoogleApi = async (method, url, body) => {
    calls.push({ method, url });
    const id = /\/(?:files|spreadsheets)\/([^/:?]+)/.exec(url)?.[1] ?? "";
    if (id === "prepared-id" && method === "GET") return { parents: ["private-folder"] };
    const file = files.get(id);
    if (!file) throw new Error(`fake: no file ${id}`);
    if (method === "DELETE") {
      files.delete(id);
      return {};
    }
    if (method === "POST" && url.includes("/copy?")) {
      const copy = `copy${files.size}`;
      files.set(copy, copyFakeFile(file));
      return { id: copy };
    }
    if (method === "POST" && url.endsWith(":batchUpdate")) {
      applyBatchUpdate(file, (body as { requests: unknown }).requests);
      opts.afterBatch?.(file);
      return {};
    }
    if (method !== "GET") throw new Error(`fake: unexpected ${method} ${url}`);
    if (url.includes("/permissions")) return { permissions: opts.permissions ?? [{ type: "user", role: "owner", emailAddress: "owner@example.com" }] };
    const query = new URL(url).searchParams;
    if (url.includes("values:batchGet")) return { valueRanges: query.getAll("ranges").map((r) => ({ values: readFakeFile(file, r, query.get("valueRenderOption")) })) };
    if (url.includes("rowMetadata")) return readRowVisibility(url, (tab, row) => file.hiddenRows?.has(rowKey(tab, row)) ?? false);
    return fakeFileMeta(file, url.includes("includeGridData"), query.get("fields")?.includes("formulaValue"));
  };
  return { api, calls, files, connect: async () => api, settings: async () => ({ api, preparedId: "prepared-id", allowedEmails: [] }) };
}

/** Links FILE to the planned client and records its history import, so the conversion steps are in turn. */
const linkFile = async (history = true) => {
  await db.update(schema.clients).set({ sheetFileId: FILE }).where(eq(schema.clients.id, plannedId));
  if (history) await db.insert(schema.auditLog).values({ action: "coaching.import", entity: "client", entityId: plannedId, meta: {} });
};
/** The hand-built file as the conversion leaves it: the client tabs only. */
const convertedFile = () => {
  const file = fakeHandBuiltFile();
  file.tabs = file.tabs.filter((t) => t.title !== COACHING_TAB && t.title !== FOOD_MENU_TAB);
  return file;
};
const ALREADY = "This sheet is already converted; press Update sheet.";
const blocked = () => {
  const file = fakeHandBuiltFile();
  file.cells.set("'Dashboard'!A1", { formula: "=Coaching!I20" });
  return file;
};
const backups = () => db.select().from(schema.sheetBackups);

describe("convertCheck", () => {
  it("reports what the conversion would do with counts only, and writes nothing", async () => {
    await linkFile();
    const { calls, connect } = fakeDrive();
    const result = await convertCheck(db, connect, plannedId, DEMO_NOW);
    expect(result, result.problems.join("\n")).toMatchObject({ ok: true, problems: [], message: "Nothing blocks the conversion. Nothing was written." });
    expect(result.counts).toMatchObject({ blockers: 0, tabs: CLIENT_TABS.length + 2 });
    expect(result.lines[0]).toMatch(/^plan version: \d+; tabs: 11; file time zone: not Etc\/UTC, will be set to Etc\/UTC; locale: not en_US, will be set to en_US$/);
    expect(calls.every((c) => c.method === "GET")).toBe(true);
  });

  it("lists the blockers by cell, and refuses before Google without a sheet or a plan", async () => {
    await linkFile();
    const result = await convertCheck(db, fakeDrive({ file: blocked() }).connect, plannedId, DEMO_NOW);
    expect(result).toMatchObject({ ok: false, counts: { blockers: 1 }, message: "The sheet cannot be converted while there are blockers. Nothing was written." });
    expect(result.problems).toEqual([expect.stringMatching(/"Dashboard" \(1 cell\): A1$/)]);
    expect(await convertCheck(db, noGoogle, newId, DEMO_NOW)).toMatchObject({ ok: false, message: "This client has no saved plan." });
    await db.update(schema.clients).set({ sheetFileId: null }).where(eq(schema.clients.id, newId));
    expect(await convertCheck(db, noGoogle, newId, DEMO_NOW)).toMatchObject({ ok: false, message: "This client has no linked sheet." });
  });
});

describe("convertCheck, out of turn and on a converted or broken file", () => {
  it("says a file already converted is converted, instead of listing blockers, and refuses before Google once recorded", async () => {
    await linkFile();
    expect(await convertCheck(db, fakeDrive({ file: convertedFile() }).connect, plannedId, DEMO_NOW)).toMatchObject({ ok: false, message: ALREADY, problems: [ALREADY] });
    expect(await convertApply(db, fakeDrive({ file: convertedFile() }).connect, plannedId, DEMO_NOW)).toMatchObject({ ok: false, message: ALREADY, backupId: null });
    await db.update(schema.clients).set({ sheetPlanVersion: 2 }).where(eq(schema.clients.id, plannedId));
    for (const step of [convertCheck, convertApply]) expect(await step(db, noGoogle, plannedId, DEMO_NOW)).toMatchObject({ ok: false, message: ALREADY });
    expect(await convertTrialCopy(db, async () => Promise.reject(new Error("signed in to Google")), plannedId, DEMO_NOW)).toMatchObject({ ok: false, message: ALREADY });
  });

  it("refuses a lost reference already showing, as the conversion would", async () => {
    await linkFile();
    const file = fakeHandBuiltFile();
    file.cells.set("'Supplements'!C3", { formula: "=#REF!+1", value: "#REF!" });
    const result = await convertCheck(db, fakeDrive({ file }).connect, plannedId, DEMO_NOW);
    expect(result).toMatchObject({ ok: false, problems: ["Supplements!R3C3=#REF! already shows a lost reference"], message: "The sheet already shows a lost reference, so it cannot be converted. Nothing was written." });
  });

  it("runs for information before the history import but says to import it first, and the trial copy and apply refuse", async () => {
    await linkFile(false);
    const result = await convertCheck(db, fakeDrive().connect, plannedId, DEMO_NOW);
    expect(result).toMatchObject({ ok: false, problems: ["Import the coaching history first: converting deletes the Coaching tab it is read from."], counts: { blockers: 0 } });
    expect(result.lines.length).toBeGreaterThan(0);
    expect(await convertApply(db, noGoogle, plannedId, DEMO_NOW)).toMatchObject({ ok: false, message: "Import the coaching history first: converting deletes the Coaching tab it is read from." });
    expect(await convertTrialCopy(db, async () => Promise.reject(new Error("signed in to Google")), plannedId, DEMO_NOW)).toMatchObject({ ok: false, copy: null });
  });
});

describe("convertTrialCopy", () => {
  it("converts a private copy, keeps it with its link, and leaves the client's sheet and the database alone", async () => {
    await linkFile();
    const fake = fakeDrive();
    const original = copyFakeFile(fake.files.get(FILE)!);
    const result = await convertTrialCopy(db, fake.settings, plannedId, DEMO_NOW);
    expect(result, result.problems.join("\n")).toMatchObject({ ok: true, copy: { url: "https://docs.google.com/spreadsheets/d/copy1/edit", private: true }, message: expect.stringMatching(/^Copy converted and read back: cells written: \d+\. Nothing was written to the client's sheet or recorded\.$/) });
    expect(result.copy?.name).toMatch(/^CONVERSION TRIAL COPY \(delete me\)/);
    expect(fake.files.get(FILE)).toEqual(original);
    expect(fake.files.get("copy1")!.tabs.map((t) => t.title)).toEqual([...CLIENT_TABS]);
    expect(await audits("sheet.convert")).toEqual([]);
    expect(await backups()).toEqual([]);
  });

  it("makes no copy while there are blockers, and deletes a shared copy", async () => {
    await linkFile();
    const fake = fakeDrive({ file: blocked() });
    expect(await convertTrialCopy(db, fake.settings, plannedId, DEMO_NOW)).toMatchObject({ ok: false, copy: null, message: "Not converting while there are blockers; nothing was written." });
    expect(fake.calls.some((c) => c.method !== "GET")).toBe(false);

    const shared = fakeDrive({ permissions: [{ type: "user", role: "owner", emailAddress: "owner@example.com" }, { type: "anyone", role: "reader" }] });
    const result = await convertTrialCopy(db, shared.settings, plannedId, DEMO_NOW);
    expect(result).toMatchObject({ ok: false, copy: null, message: "Refused; no copy is left. Nothing was written to the client's sheet or recorded." });
    expect(result.problems[0]).toMatch(/shared with 1 account beyond its owner/);
    expect([...shared.files.keys()]).toEqual([FILE]);
  });
});

describe("convertApply", () => {
  it("converts, keeps the backup in the database and names it in the audit row", async () => {
    await linkFile();
    const fake = fakeDrive();
    const result = await convertApply(db, fake.connect, plannedId, DEMO_NOW);
    expect(result, result.message).toMatchObject({ ok: true, sheetChanged: true, backupId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
    expect(result.lines).toContain(`backup: sheet backup ${result.backupId} in the database (the Coaching tab's values and formulas, the cells written and the dropdowns removed; not its notes or dropdowns, the Food Menu or formatting: the sheet's Version history is the full restore)`);
    const [backup] = await backups();
    expect(backup).toMatchObject({ id: result.backupId, clientId: plannedId, kind: "convert" });
    expect((backup.data as ConversionBackup).fileId).toBe(FILE);
    const [audit] = await audits("sheet.convert");
    expect(audit.meta).toMatchObject({ backupId: result.backupId, coachingCells: result.counts.coachingCells });
    expect(fake.files.get(FILE)!.tabs.map((t) => t.title)).toEqual([...CLIENT_TABS]);

    // Once converted, the check and a second apply refuse.
    const again = await convertApply(db, fake.connect, plannedId, DEMO_NOW);
    expect(again).toMatchObject({ ok: false, sheetChanged: false, backupId: null });
    expect(await backups()).toHaveLength(1);
  });

  it("names the backup and the problems by address, not the values read, when the read-back fails after the batch", async () => {
    await linkFile();
    const fake = fakeDrive({ afterBatch: (file) => file.cells.set("'High Day'!C21", "Test stale food") });
    const result = await convertApply(db, fake.connect, plannedId, DEMO_NOW);
    expect(result).toMatchObject({ ok: false, sheetChanged: true, backupId: expect.stringMatching(/^[0-9a-f-]{36}$/), problems: ["High Day!C21 does not read back as written"] });
    expect(result.message).toBe(`The conversion was sent but did not finish cleanly; nothing was recorded. The backup is sheet backup ${result.backupId} in the database; the sheet's Version history is the full restore.`);
    expect(JSON.stringify(result)).not.toContain("Test stale food");
    expect((await backups()).map((b) => b.id)).toEqual([result.backupId]);
    expect(await audits("sheet.convert")).toEqual([]);
  });

  it("refuses inside a transaction, so the backup can never wait for the commit", async () => {
    await linkFile();
    await db.transaction(async (tx) => {
      await expect(convertApply(tx, fakeDrive().connect, plannedId, DEMO_NOW)).rejects.toThrow(/not inside a transaction/);
    });
  });

  it("writes nothing and saves no backup while there are blockers", async () => {
    await linkFile();
    const fake = fakeDrive({ file: blocked() });
    expect(await convertApply(db, fake.connect, plannedId, DEMO_NOW)).toMatchObject({ ok: false, backupId: null, sheetChanged: false, message: "Not converting while there are blockers; nothing was written." });
    expect(fake.calls.some((c) => c.method !== "GET")).toBe(false);
    expect(await backups()).toEqual([]);
    expect(await audits("sheet.convert")).toEqual([]);
  });
});

/** A Supplements tab as Google returns it for the part read: the template's labels plus what the app would write for `plan`. */
function supplementsBody(plan: Plan, over: Record<string, SheetReadCell> = {}) {
  const text = (value: string): SheetReadCell => ({ userEnteredValue: { stringValue: value }, effectiveValue: { stringValue: value } });
  const labels = { A1: "SUPPLEMENT PROTOCOL", A3: "Supplement", B3: "Daily dosage", C3: "Timing", D3: "With / without food", E3: "Notes", F3: "Link" };
  const cells: Record<string, SheetReadCell> = {
    ...Object.fromEntries(Object.entries(labels).map(([a1, v]) => [a1, text(v)])),
    ...Object.fromEntries(Object.entries(planToSupplementsTab(plan)[SUPPLEMENTS_TAB]).filter(([, v]) => v !== "").map(([a1, v]) => [a1, text(String(v))])),
    ...over,
  };
  const rows: SheetReadCell[][] = [];
  for (const [a1, cell] of Object.entries(cells)) {
    const { row, column } = cellIndex(a1);
    (rows[row] ??= [])[column] = cell;
  }
  return { sheets: [{ properties: { title: SUPPLEMENTS_TAB }, data: [{ rowData: Array.from(rows, (r) => ({ values: Array.from(r ?? [], (c) => c ?? {}) })) }] }] };
}

describe("readPart", () => {
  const listed = () => {
    const p = readablePlan();
    p.supplements.managed = true;
    p.supplements.rows[0] = { name: "Test powder", dosage: "5 g", timing: "Morning", withFood: "With food", notes: "", link: "" };
    return p;
  };

  beforeEach(async () => {
    await db.insert(schema.planVersions).values({ clientId: newId, version: 1, data: readablePlan(), effectiveFromWeek: 2 });
    await db.update(schema.clients).set({ sheetPlanVersion: 1 }).where(eq(schema.clients.id, newId));
  });

  it("refuses until the sheet is converted", async () => {
    await db.update(schema.clients).set({ sheetPlanVersion: null }).where(eq(schema.clients.id, newId));
    expect(await readPart(db, noGoogle, newId, DEMO_NOW, "supplements", "check")).toMatchObject({ ok: false, message: "Convert the sheet first: the supplement list is taken over once the sheet is converted." });
  });

  it("checks the supplement list, saves it as a new managed version after checking again, then refuses a repeat", async () => {
    let body = supplementsBody(listed());
    const fake = fakeSheet({ get: () => body });
    const check = await readPart(db, fake.connect, newId, DEMO_NOW, "supplements", "check");
    expect(check, check.lines.join("\n")).toMatchObject({ ok: true, problems: [], message: "Save would save this as a new plan version. Nothing was written.", counts: { differ: 0, otherChanges: 0 } });
    expect(check.lines).toEqual([
      "latest plan: version 1, supplements not managed yet",
      "layout: matches the template",
      "read problems: 0",
      "supplements: 1 row(s) with a name; rows filled: 4",
      "validation: the plan with the supplement list is valid for the app",
      "compare: 90 supplement cells, 0 would change at the next Update sheet",
      "stored another way but reading the same (a number as text, or spaces around the text): 0",
    ]);
    expect(JSON.stringify(check)).not.toContain("Test powder");
    expect(await versions(newId)).toHaveLength(1);

    const saved = await readPart(db, fake.connect, newId, DEMO_NOW, "supplements", "save");
    expect(saved).toMatchObject({ ok: true, message: expect.stringMatching(/^Saved as plan version 2 with \d+ changed field\(s\); the sheet was not written\.$/) });
    const [v2] = await versions(newId);
    expect(v2).toMatchObject({ version: 2, effectiveFromWeek: 2 });
    expect(withDefaults(v2.data).supplements).toEqual(listed().supplements);

    body = supplementsBody(listed());
    const again = await readPart(db, fake.connect, newId, DEMO_NOW, "supplements", "save");
    expect(again).toMatchObject({ ok: false, problems: ["the app already manages this client's supplement list (edit it in the plan editor)"] });
    expect(await versions(newId)).toHaveLength(2);
  });

  it("refuses a save when a cell changed after the check, naming it by address", async () => {
    let body = supplementsBody(listed());
    const fake = fakeSheet({ get: () => body });
    expect(await readPart(db, fake.connect, newId, DEMO_NOW, "supplements", "check")).toMatchObject({ ok: true });
    body = supplementsBody(listed(), { B4: { userEnteredValue: { formulaValue: "=1+1" }, effectiveValue: { numberValue: 2 } } });
    const saved = await readPart(db, fake.connect, newId, DEMO_NOW, "supplements", "save");
    expect(saved.ok).toBe(false);
    expect(saved.lines).toContain("  Supplements!B4 holds a formula");
    expect(saved.message).toMatch(/^Not saved: .*Nothing was written\.$/);
    expect(await versions(newId)).toHaveLength(1);
  });

  const parts: SheetPart[] = ["training", "supplements", "dayNotes", "dashboard", "standardTexts"];

  it("refuses every part without signing in when there is no linked sheet, and a read without the part's tab", async () => {
    for (const part of parts) {
      await db.update(schema.clients).set({ sheetFileId: SHEET }).where(eq(schema.clients.id, newId));
      for (const mode of ["check", "save"] as StepMode[]) {
        const result = await readPart(db, fakeSheet({ get: () => ({ sheets: [] }) }).connect, newId, DEMO_NOW, part, mode);
        expect(result, part).toMatchObject({ ok: false, message: expect.stringMatching(/^The sheet could not be read \(the file has no .* tab\)\. Nothing was written\.$/) });
      }
      await db.update(schema.clients).set({ sheetFileId: null }).where(eq(schema.clients.id, newId));
      expect(await readPart(db, noGoogle, newId, DEMO_NOW, part, "check"), part).toMatchObject({ ok: false, message: "This client has no linked sheet." });
    }
    expect(await versions(newId)).toHaveLength(1);
    expect(await db.select().from(schema.auditLog).where(and(eq(schema.auditLog.entityId, newId)))).toEqual([]);
  });
});

// The other four parts, each through check and save on a Google answering the part's one read from its cells.

const text = (value: string): SheetReadCell => ({ userEnteredValue: { stringValue: value }, effectiveValue: { stringValue: value } });
const plain = (value: number): SheetReadCell => ({ userEnteredValue: { numberValue: value }, effectiveValue: { numberValue: value }, formattedValue: String(value) });
const formula = (source: string, shown: string): SheetReadCell => ({ userEnteredValue: { formulaValue: source }, effectiveValue: { stringValue: shown } });
/** A number formatted `0.0`, as the template's water and weight boxes hold it. */
const oneDecimal = (value: number): SheetReadCell => ({ ...plain(value), formattedValue: value.toFixed(1), effectiveFormat: { numberFormat: { type: "NUMBER", pattern: "0.0" } } });

type TabCells = Record<string, Record<string, SheetReadCell>>;

const a1Of = (column: number, row: number) => {
  let name = "";
  for (let n = column + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return `${name}${row + 1}`;
};

/**
 * Answers a part read (`spreadsheets.get` with ranges and a field mask) from `cells` by tab: one grid per range, from
 * the range's first cell, with every row's visibility (`hiddenRows`, 1-based, by tab).
 */
function partResponse(url: string, cells: TabCells, hiddenRows: Record<string, ReadonlySet<number>> = {}) {
  const sheets = new Map<string, { startRow: number; startColumn: number; rowData: { values: SheetReadCell[] }[]; rowMetadata: { hiddenByUser?: boolean }[] }[]>();
  for (const range of new URL(url).searchParams.getAll("ranges")) {
    const m = /^'(.*)'!([A-Z]+\d+):([A-Z]+\d+)$/.exec(range);
    if (!m) throw new Error(`fake: unexpected range ${range}`);
    const tab = m[1].replace(/''/g, "'");
    const [from, to] = [cellIndex(m[2]), cellIndex(m[3])];
    const rows = Array.from({ length: to.row - from.row + 1 }, (_, r) => ({ values: Array.from({ length: to.column - from.column + 1 }, (_, c) => cells[tab]?.[a1Of(from.column + c, from.row + r)] ?? {}) }));
    const rowMetadata = rows.map((_, r) => (hiddenRows[tab]?.has(from.row + r + 1) ? { hiddenByUser: true } : {}));
    (sheets.get(tab) ?? sheets.set(tab, []).get(tab)!).push({ startRow: from.row, startColumn: from.column, rowData: rows, rowMetadata });
  }
  return { sheets: [...sheets].map(([title, data]) => ({ properties: { title }, data })) };
}

/** What the app writes for `plan` on each tab, as typed cells: text, or a number made by `asNumber`. */
const written = (app: Record<string, Record<string, string | number>>, asNumber: (tab: string, a1: string, v: number) => SheetReadCell = (_t, _a, v) => plain(v)): TabCells =>
  Object.fromEntries(Object.entries(app).map(([tab, cells]) => [tab, Object.fromEntries(Object.entries(cells).filter(([, v]) => v !== "").map(([a1, v]) => [a1, typeof v === "number" ? asNumber(tab, a1, v) : text(String(v))]))]));

const merge = (...all: TabCells[]): TabCells => {
  const out: TabCells = {};
  for (const cells of all) for (const [tab, byCell] of Object.entries(cells)) out[tab] = { ...out[tab], ...byCell };
  return out;
};

describe("readPart, the other parts", () => {
  beforeEach(async () => {
    await db.insert(schema.planVersions).values({ clientId: newId, version: 1, data: readablePlan(), effectiveFromWeek: 2 });
    await db.update(schema.clients).set({ sheetPlanVersion: 1 }).where(eq(schema.clients.id, newId));
  });

  /** Runs the part's check, expecting it clean, then its save, and returns both and the new version's plan. */
  const checkThenSave = async (part: SheetPart, cells: TabCells, hiddenRows: Record<string, ReadonlySet<number>> = {}) => {
    const fake = fakeSheet({ get: (url) => partResponse(url, cells, hiddenRows) });
    const check = await readPart(db, fake.connect, newId, DEMO_NOW, part, "check");
    expect(check, check.lines.join("\n") + check.problems.join("\n")).toMatchObject({ ok: true, problems: [], message: "Save would save this as a new plan version. Nothing was written." });
    expect(await versions(newId)).toHaveLength(1);
    const saved = await readPart(db, fake.connect, newId, DEMO_NOW, part, "save");
    expect(saved, saved.message).toMatchObject({ ok: true, message: expect.stringMatching(/^Saved as plan version 2 with \d+ changed field\(s\); the sheet was not written\.$/) });
    const [v2] = await versions(newId);
    expect(v2).toMatchObject({ version: 2, effectiveFromWeek: 2 });
    return { check, saved, plan: withDefaults(v2.data) };
  };

  it("training: saves the programme, and says which hidden rows the next Update sheet shows", async () => {
    const plan = readablePlan();
    plan.training.managed = true;
    plan.training.program = "Test programme";
    plan.training.days.mon.session = "Test push";
    plan.training.days.mon.exercises[0] = { name: "Test press", warmupSets: "2", workingSets: "3", repRange: "8-10", rir: "1-2", notes: "" };
    plan.training.days.sat.exercises[8] = { name: "Test walk", warmupSets: "", workingSets: "1", repRange: "", rir: "", notes: "" };
    const labels: Record<string, SheetReadCell> = { A1: text("TRAINING PLAN"), A10: text("Program:"), A11: text("Phase / Block:"), D11: text("Span") };
    ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY", "SUNDAY"].forEach((name, d) => {
      const banner = 13 + 13 * d;
      labels[`A${banner}`] = formula(`="DAY ${d + 1}"`, `DAY ${d + 1}  —  ${name}`);
      labels[`B${banner + 1}`] = formula(`="${name}"`, name);
      ["Exercise", "Warmup Sets", "Working Sets", "Rep Range", "RIR", "Notes"].forEach((h, c) => (labels[`${"ABCDEF"[c]}${banner + 2}`] = text(h)));
    });
    // Saturday's and Sunday's exercise rows are hidden, as in the template.
    const hidden = new Set(Array.from({ length: 102 }, (_, i) => i + 1).filter((row) => (row >= 80 && row <= 89) || (row >= 93 && row <= 102)));
    const { check, plan: saved } = await checkThenSave("training", merge({ [TRAINING_TAB]: labels }, written(planToTrainingTab(plan))), { [TRAINING_TAB]: hidden });
    expect(check.lines).toContain("hidden now, shown by the next Update sheet (with the same Logbook blocks): Training Plan rows 78-89");
    expect(check.lines).toContain("compare: 388 programme cells, 0 would change at the next Update sheet");
    expect(JSON.stringify(check)).not.toContain("Test press");
    expect(saved.training).toEqual(plan.training);
  });

  it("day notes: saves the notes and water on the three day tabs", async () => {
    const plan = readablePlan();
    plan.dayNotes.managed = true;
    plan.dayNotes.sensitivities = "Test sensitivity";
    plan.dayNotes.meals.high[0] = { notes: "Test note one", water: 0.5 };
    plan.dayNotes.meals.low[1] = { notes: "Test note two", water: null };
    const template: Record<string, SheetReadCell> = { M10: text("FOOD SENSITIVITIES"), O20: text("NOTES") };
    for (let n = 1; n <= MAX_MEALS; n++) {
      template[`O${mealFirstRow(n) + 5}`] = text("WATER (L)");
      template[`O${mealFirstRow(n) + 6}`] = text("ADDED SALT (tsp)");
      template[`O${intraRow(n)}`] = formula('=IF(D30>0,"Test intra line","")', "Test intra line");
    }
    const tabs = Object.fromEntries(DIETS.map((d) => [DAY_TAB[d], template]));
    const { check, plan: saved } = await checkThenSave("dayNotes", merge(tabs, written(planToDayNotesCells(plan), (_t, _a, v) => oneDecimal(v))));
    expect(check.lines).toContainEqual(expect.stringMatching(/^High Day: 1 meal\(s\) with notes, 1 with water, 3 meal\(s\) in use; cells filled: [A-Z]+\d+(, [A-Z]+\d+)*$/));
    expect(check.lines).toContain("compare: 51 day notes cells, 0 would change at the next Update sheet");
    expect(JSON.stringify(check)).not.toContain("Test note one");
    expect(saved.dayNotes).toEqual(plan.dayNotes);
  });

  it("Dashboard details: checks the date of birth against the client's day and the contact cells against the record", async () => {
    const plan = readablePlan();
    plan.dashboard = { ...plan.dashboard, managed: true, dob: "1995-03-01", heightFt: 5, heightIn: 10.5, prevStageWeight: 180.4, endDate: "2027-05-01", division: "Test division" };
    plan.dashboard.keyDates[0] = { date: "2027-01-15", event: "Test event" };
    const labels = { A5: "Name", A6: "Email", A7: "Phone", A8: "DOB (mm/dd/yy)", A9: "Height", C9: "ft", E9: "in", A11: "Prev. stage wt (lbs)", A16: "End date", A17: "Division", G11: "KEY DATES", G12: "Date", H12: "Event", J21: "Free meal" };
    const dates = new Set(["B16", ...Array.from({ length: MAX_KEY_DATES }, (_, i) => keyDateCell(i + 1))]);
    const asDate = (v: number): SheetReadCell => ({ ...plain(v), formattedValue: "date", effectiveFormat: { numberFormat: { type: "DATE", pattern: "ddd m/d/yyyy" } } });
    const contact = { name: "Sam Fiction", email: null, phone: null };
    const cells = merge(
      { [DASHBOARD_TAB]: Object.fromEntries(Object.entries(labels).map(([a1, v]) => [a1, text(v)])) },
      written(planToDashboardCells(plan, contact), (_t, a1, v) => (dates.has(a1) ? asDate(v) : a1 === "B11" ? oneDecimal(v) : plain(v))),
    );

    // An email on the sheet the client record does not have: Update sheet would clear it, so the save is refused.
    const fake = fakeSheet({ get: (url) => partResponse(url, merge(cells, { [DASHBOARD_TAB]: { B6: text("other@example.com") } })) });
    const refused = await readPart(db, fake.connect, newId, DEMO_NOW, "dashboard", "check");
    expect(refused.ok).toBe(false);
    expect(refused.lines[0]).toBe("client record: email empty, phone empty");
    expect(refused.lines).toContain("  Dashboard!B6 differ from the client record; fix the record (contact form) or the sheet first");
    expect(JSON.stringify(refused)).not.toMatch(/other@example|Sam Fiction/);

    // A date of birth after the client's own today (26 Oct 2026, New York) does not validate.
    const unborn = await readPart(db, fakeSheet({ get: (url) => partResponse(url, merge(cells, { [DASHBOARD_TAB]: { B8: text("10/27/2026") } })) }).connect, newId, DEMO_NOW, "dashboard", "check");
    expect(unborn.ok).toBe(false);
    expect(unborn.lines.some((l) => l.startsWith("  Dashboard!B8: "))).toBe(true);

    const { plan: saved } = await checkThenSave("dashboard", cells);
    expect(saved.dashboard).toEqual(plan.dashboard);
  });

  it("standard texts: counts the values typed in the editor that the sheet's replace", async () => {
    // Plan v1 holds a disclaimer typed in the editor while the switch was off.
    const before = readablePlan();
    before.standardTexts.disclaimer = "Test old disclaimer";
    await db.update(schema.planVersions).set({ data: before }).where(eq(schema.planVersions.clientId, newId));
    const plan = readablePlan();
    plan.standardTexts = { ...plan.standardTexts, managed: true, disclaimer: "Test disclaimer", overview: "Test overview" };
    plan.standardTexts.expectations[0] = "Test expectation";
    const dayTab = { A10: text("MEAL PLAN OVERVIEW"), H10: text("NOTES") };
    const template: TabCells = {
      [DASHBOARD_TAB]: { A31: text("EXPECTATIONS"), A38: text("DISCLAIMER") },
      [DAILY_TRACKER_TAB]: { L6: text("DAILY LOG & METRICS"), P6: text("MEAL PLAN NOTES"), T6: text("ACTIVITY NOTES") },
      ...Object.fromEntries(DIETS.map((d) => [DAY_TAB[d], dayTab])),
    };
    const { check, plan: saved } = await checkThenSave("standardTexts", merge(template, written(planToStandardTextsCells(plan))));
    expect(check.lines).toContain("standard texts fields the save would change in the stored plan: 3, of which 1 held a value there (replaced by the sheet's)");
    expect(JSON.stringify(check)).not.toContain("Test old disclaimer");
    expect(saved.standardTexts).toEqual(plan.standardTexts);
  });
});
