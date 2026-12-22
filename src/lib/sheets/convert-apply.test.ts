import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../../db/migrate-sql";
import { seedDemo } from "../../db/seed-demo";
import * as schema from "../../db/schema";
import { testPg } from "../../db/test-pg";
import { DEMO_NOW } from "../demo";
import { CLIENT_TABS, COACHING_TAB, FOOD_MENU_TAB } from "./client-file";
import { templateCoachingFormulas } from "./client-formulas";
import { type BackupWriter, CONVERSION_FIELDS, type ConversionBackup, buildConversionRequests, convertClientSheet, convertSheetCopy, dbBackupWriter, isTimeout, printableProblem } from "./convert-apply";
import type { GoogleApi } from "./google-api-type";
import { buildClientShapeRequests } from "./sheet-write";
import { FAKE_FOOD_LOOKUP, type FakeSheetFile, applyBatchUpdate, copyFakeFile, fakeConversionWrites, fakeFileMeta, fakeHandBuiltFile, readFakeFile, readRowVisibility, rowKey } from "./test-grid";
import { updateClientSheet } from "./update-sheet";

let db: ReturnType<typeof drizzle<typeof schema>>;
let clientId: string;
let noPlanId: string;

beforeEach(async () => {
  const pg = testPg();
  await applyMigrations((s) => pg.exec(s));
  db = drizzle(pg, { schema });
  await seedDemo(db);
  const all = await db.select().from(schema.clients);
  const planned = new Set((await db.select().from(schema.planVersions)).map((p) => p.clientId));
  clientId = all.find((c) => planned.has(c.id))!.id;
  [{ id: noPlanId }] = await db
    .insert(schema.clients)
    .values({ displayName: "No Plan", timezone: "America/New_York", sheetFileId: "client-file-2" })
    .returning({ id: schema.clients.id });
  return async () => {
    await pg.close();
  };
});

const FILE = "client-file-1";
const FM = `'${FOOD_MENU_TAB}'`;
const linkSheet = (id = FILE) => db.update(schema.clients).set({ sheetFileId: id }).where(eq(schema.clients.id, clientId));
const clientRow = async () => (await db.select().from(schema.clients).where(eq(schema.clients.id, clientId)))[0];
const audits = () => db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "sheet.convert"));
const convert = (api: GoogleApi, id = clientId, saveBackup: BackupWriter = dbBackupWriter(db)) => convertClientSheet(db, async () => api, id, DEMO_NOW, { saveBackup });

type Fake = { file?: FakeSheetFile; failBatch?: boolean | Error; afterBatch?: (file: FakeSheetFile) => void };

/**
 * A fake Google holding one hand-built client file (see `fakeHandBuiltFile`). It answers metadata reads (with the
 * formulas only when the field mask asks for them) and values reads from the file's state, and applies a batchUpdate
 * all or nothing (see `applyBatchUpdate`; `afterBatch` then changes the file, to stand for a write Google applied
 * differently), so the read-back sees the converted file. It also answers the Drive read of the file's owner (the
 * coaching account) that Update sheet makes. Anything else throws.
 */
function fakeGoogle(opts: Fake = {}) {
  const file = opts.file ?? fakeHandBuiltFile();
  const calls: { method: string; url: string; body?: unknown }[] = [];
  const api: GoogleApi = async (method, url, body) => {
    calls.push({ method, url, body });
    if (method === "GET" && url.startsWith(`https://www.googleapis.com/drive/v3/files/${FILE}?`) && url.includes("fields=owners")) return { owners: [{ emailAddress: "coach@example.com", me: true }] };
    if (!url.startsWith(`https://sheets.googleapis.com/v4/spreadsheets/${FILE}`)) throw new Error(`fake: unexpected ${method} ${url}`);
    if (method === "POST" && url.endsWith(":batchUpdate")) {
      if (opts.failBatch) throw opts.failBatch instanceof Error ? opts.failBatch : new Error("POST batchUpdate -> 500");
      applyBatchUpdate(file, (body as { requests: unknown }).requests);
      opts.afterBatch?.(file);
      return {};
    }
    if (method !== "GET") throw new Error(`fake: unexpected ${method}`);
    const query = new URL(url).searchParams;
    if (url.includes("values:batchGet")) return { valueRanges: query.getAll("ranges").map((r) => ({ values: readFakeFile(file, r, query.get("valueRenderOption")) })) };
    if (url.includes("rowMetadata")) return readRowVisibility(url, (tab, row) => file.hiddenRows?.has(rowKey(tab, row)) ?? false);
    return fakeFileMeta(file, url.includes("includeGridData"), query.get("fields")?.includes("formulaValue"));
  };
  return { api, calls, file };
}

const writesTo = <T extends { method: string }>(calls: T[]) => calls.filter((c) => c.method !== "GET");
const backups = () => db.select().from(schema.sheetBackups);
const titles = (file: FakeSheetFile) => file.tabs.map((t) => t.title);

const expectNothingRecorded = async () => {
  const row = await clientRow();
  expect(row.sheetPlanVersion).toBeNull();
  expect(row.sheetWrittenAt).toBeNull();
  expect(await audits()).toHaveLength(0);
};

describe("buildConversionRequests", () => {
  const tabIds = Object.fromEntries(fakeHandBuiltFile().tabs.map((t) => [t.title, t.sheetId]));
  const writes = fakeConversionWrites(DEMO_NOW);
  const built = buildConversionRequests(tabIds, writes);

  it("sets the zone and locale, removes the day-tab dropdowns, writes every cell, then deletes Coaching and the Food Menu, in that order", () => {
    const cells = Object.values(writes).reduce((n, tab) => n + Object.keys(tab).length, 0);
    expect(built.map((r) => Object.keys(r).join())).toEqual(["updateSpreadsheetProperties", ...Array(6).fill("setDataValidation"), ...Array(cells).fill("updateCells"), "deleteSheet", "deleteSheet"]);
    expect(built[0]).toEqual({ updateSpreadsheetProperties: { properties: { timeZone: "Etc/UTC", locale: "en_US" }, fields: "timeZone,locale" } });
    expect(built.slice(-2)).toEqual([{ deleteSheet: { sheetId: tabIds[COACHING_TAB] } }, { deleteSheet: { sheetId: tabIds[FOOD_MENU_TAB] } }]);
    expect(built).toEqual(buildClientShapeRequests(tabIds, writes));
  });

  it("sends no rename, no range clear and nothing to the coach tabs but their deletion", () => {
    const coach = new Set([tabIds[COACHING_TAB], tabIds[FOOD_MENU_TAB]]);
    const ranged = built.slice(0, -2).map((r) => (Object.values(r)[0] as { range?: { sheetId: number } }).range?.sheetId);
    expect(ranged.some((id) => id !== undefined && coach.has(id))).toBe(false);
    expect(built.some((r) => "updateSheetProperties" in r)).toBe(false);
    // Every updateCells carries its one cell: none is a bare range, which would clear it.
    expect(built.filter((r) => "updateCells" in r).every((r) => (r.updateCells as { rows?: unknown[] }).rows?.length === 1)).toBe(true);
  });

  it("refuses bad writes, writes that leave a managed formula out, and a missing tab", () => {
    expect(() => buildConversionRequests(tabIds, { ...writes, Coaching: { B5: 1 } })).toThrow(/coach-only tab "Coaching"/);
    const dashboard = Object.fromEntries(Object.entries(writes.Dashboard).filter(([cell]) => cell !== "I5"));
    expect(() => buildConversionRequests(tabIds, { ...writes, Dashboard: dashboard })).toThrow(/1 managed formula cell is not written as a formula: Dashboard!I5/);
    const noFoodMenu = Object.fromEntries(Object.entries(tabIds).filter(([title]) => title !== FOOD_MENU_TAB));
    expect(() => buildConversionRequests(noFoodMenu, writes)).toThrow(/no "Coach - Food Menu" tab/);
  });
});

describe("the dry run's field mask", () => {
  it("asks for formulas, rules and the locale, never a typed value", () => {
    expect(CONVERSION_FIELDS).toContain("properties(timeZone,locale)");
    expect(CONVERSION_FIELDS).toContain("userEnteredValue.formulaValue");
    expect(CONVERSION_FIELDS).not.toMatch(/effectiveValue|formattedValue|userEnteredValue[,)]/);
  });
});

describe("printableProblem", () => {
  it("leaves out the values a read-back mismatch quotes, on tabs with spaces in their names too", () => {
    expect(printableProblem('High Day!C21 reads back "Chicken; breast" but "Rice" was written')).toBe("High Day!C21 does not read back as written");
    expect(printableProblem('Dashboard!I5 reads back "=IF(1=1,\\"x\\")" but the formula "=IF((\\"Monday\\")=\\"\\",\\"\\",(\\"Monday\\"))" was written')).toBe("Dashboard!I5 does not read back as written");
    expect(printableProblem('Low Day!D32 reads back "a\nb" but 200 was written')).toBe("Low Day!D32 does not read back as written");
  });
  it("leaves out the time zone and the locale, and keeps problems that quote no values", () => {
    expect(printableProblem("the file time zone is Europe/London, not Etc/UTC")).toBe("the file time zone is not Etc/UTC");
    expect(printableProblem("the file locale is en_GB, not en_US")).toBe("the file locale is not en_US");
    expect(printableProblem('tab "Logbook" is not protected')).toBe('tab "Logbook" is not protected');
    expect(printableProblem("Dashboard!R1C2=#N/A shows an error value the sheet before the conversion did not (or a lost reference)")).toContain("Dashboard!R1C2=#N/A");
    expect(printableProblem("Dashboard!B2 holds a formula with a lost reference (#REF!)")).toBe("Dashboard!B2 holds a formula with a lost reference (#REF!)");
  });
});

describe("convertClientSheet", () => {
  it("refuses without signing in to Google when there is no sheet, no saved plan, or no client", async () => {
    let signIns = 0;
    const run = (id: string) => convertClientSheet(db, async () => (signIns++, fakeGoogle().api), id, DEMO_NOW, { saveBackup: dbBackupWriter(db) });
    expect(await run(clientId)).toMatchObject({ ok: false, sheetChanged: false, message: "This client has no linked sheet to convert." });
    expect(await run(noPlanId)).toMatchObject({ ok: false, message: "Save a plan first; the converted sheet is written from it." });
    expect(await run("not-an-id")).toMatchObject({ ok: false, message: "That client no longer exists." });
    expect(signIns).toBe(0);
  });

  it("backs up, converts in one batch, reads back and records the version with counts only", async () => {
    await linkSheet();
    const { api, calls, file } = fakeGoogle();
    const result = await convert(api);
    expect(result, result.message).toMatchObject({ ok: true, fileId: FILE });
    if (!result.ok) return;

    // One write, a batchUpdate, after the backup's reads; nothing copied, deleted or shared.
    expect(writesTo(calls)).toHaveLength(1);
    expect(writesTo(calls)[0].url).toBe(`https://sheets.googleapis.com/v4/spreadsheets/${FILE}:batchUpdate`);
    const batchAt = calls.indexOf(writesTo(calls)[0]);
    const wholeCoaching = calls.findIndex((c) => new URL(c.url).searchParams.getAll("ranges").includes("'Coaching'") && c.url.includes("valueRenderOption=FORMULA"));
    expect(wholeCoaching).toBeGreaterThan(-1);
    expect(wholeCoaching).toBeLessThan(batchAt);

    // The file is now an app-made client file: the nine client tabs with their ids, UTC, en_US, no Food Menu dropdowns.
    expect(file.tabs.map((t) => [t.title, t.sheetId])).toEqual(CLIENT_TABS.map((title, i) => [title, 100 + i]));
    expect(file).toMatchObject({ timeZone: "Etc/UTC", locale: "en_US" });
    expect([...file.validation.keys()]).toEqual(["'Supplements'!B2"]);
    expect([...file.cells.keys()].some((key) => key.startsWith("'Coaching'!") || key.startsWith(`${FM}!`))).toBe(false);
    // No formula names a deleted tab or lost its reference; the food lookup is a plain value now.
    const formulas = [...file.cells.values()].flatMap((cell) => (typeof cell === "object" ? [cell.formula] : []));
    expect(formulas.length).toBe(316);
    expect(formulas.some((f) => /coaching!|food menu|#REF!/i.test(f))).toBe(false);
    expect(typeof file.cells.get("'High Day'!E21")).not.toBe("object");
    expect(file.cells.get("'Dashboard'!AB2")).toEqual({ formula: "=IF(OR(('Daily Tracker'!$E$13)=\"\",$B$10=\"\"),NA(),('Daily Tracker'!$E$13)-$B$10)" });

    // The backup: one sheet_backups row for the client, with the old zone, locale, tabs and cells.
    const [saved] = await backups();
    expect(saved).toMatchObject({ id: result.backupId, clientId, kind: "convert", createdAt: DEMO_NOW });
    const backup = saved.data as ConversionBackup;
    expect(backup).toMatchObject({ kind: "sheet-conversion-backup", version: 2, clientId, fileId: FILE, timeZone: "Europe/London", locale: "en_GB" });
    expect(backup.tabs).toContainEqual({ title: FOOD_MENU_TAB, sheetId: 100 + CLIENT_TABS.length + 1, hidden: false });
    // The whole Coaching tab, as typed and as shown: phase, note, billing, week numbers and its formulas.
    expect(backup.coaching.entered[17].slice(0, 6)).toEqual([1, "", "", "Cut", "", "=IF('Daily Tracker'!$E$13=\"\",\"\",'Daily Tracker'!$E$13)"]);
    expect(backup.coaching.entered[17][19]).toBe("coach note");
    expect(backup.coaching.entered[11][11]).toBe(120);
    expect(backup.coaching.value[17][5]).toBe("");
    expect(backup.coaching.entered[68][0]).toBe(52);
    // Every written cell as it was: a Food Menu lookup, a template formula, and cells that were empty.
    expect(backup.cells["High Day"].E21).toEqual({ entered: FAKE_FOOD_LOOKUP, value: "g" });
    expect(backup.cells.Dashboard.I5.entered).toBe(templateCoachingFormulas().Dashboard.I5);
    expect(backup.cells["High Day"].D21).toEqual({ entered: "", value: "" });
    expect(Object.values(backup.cells).reduce((n, cells) => n + Object.keys(cells).length, 0)).toBe(result.cellsWritten);
    // The dropdowns the batch removes, as read; one it keeps is not in the backup.
    expect(backup.validations).toEqual({
      "High Day": { C21: { condition: { type: "ONE_OF_RANGE", values: [{ userEnteredValue: `=${FM}!$A$6:$A$21` }] } } },
      "Low Day": { P27: { condition: { type: "ONE_OF_RANGE", values: [{ userEnteredValue: `=${FM}!$A$98:$A$105` }] } } },
    });

    // 54 formulas the app's expressions stand in for, 52 week numbers and 4 typed cells.
    expect(result.coachingCells).toBe(110);
    const row = await clientRow();
    expect(row.sheetPlanVersion).toBe(result.planVersion);
    expect(row.sheetWrittenAt).toEqual(DEMO_NOW);
    const [audit] = await audits();
    expect(audit).toMatchObject({ entity: "client", entityId: clientId });
    expect(audit.meta).toEqual({ planVersion: result.planVersion, cellsWritten: result.cellsWritten, coachingCells: 110, backupId: result.backupId });

    // Update sheet now accepts the file, replacing the hand-made locks the conversion left with the app's, and a second conversion refuses it.
    const updated = await updateClientSheet(db, async () => api, clientId, DEMO_NOW);
    expect(updated, updated.message).toMatchObject({ ok: true, message: expect.stringContaining("Protection reset on 9 tabs.") });
    expect(await convert(api)).toMatchObject({ ok: false, sheetChanged: false, message: expect.stringMatching(/already converted.*nothing was written/) });
    expect(await backups()).toHaveLength(1);
  });

  it("refuses with nothing written or backed up when the dry run finds a blocker", async () => {
    await linkSheet();
    const file = fakeHandBuiltFile();
    file.cells.set("'Dashboard'!A1", { formula: "=Coaching!I20" });
    const { api, calls } = fakeGoogle({ file });
    const result = await convert(api);
    expect(result).toMatchObject({ ok: false, sheetChanged: false, message: expect.stringMatching(/nothing was written \(1 problem: formulas that read "Coaching" \(deleted\) in cells the app's formula table does not have on "Dashboard" \(1 cell\): A1\)/) });
    expect(writesTo(calls)).toEqual([]);
    expect(await backups()).toEqual([]);
    expect(titles(file)).toContain(COACHING_TAB);
    await expectNothingRecorded();
  });

  it("refuses a sheet that already shows a lost reference on a tab that stays, but not for one on a deleted tab", async () => {
    await linkSheet();
    const file = fakeHandBuiltFile();
    file.cells.set("'Coaching'!Z1", { formula: "=#REF!", value: "#REF!" });
    file.cells.set("'Supplements'!C3", { formula: "=#REF!+1", value: "#REF!" });
    const { api, calls } = fakeGoogle({ file });
    expect(await convert(api)).toMatchObject({ ok: false, sheetChanged: false, message: expect.stringMatching(/already shows a lost reference, so nothing was written \(1 problem: Supplements!R3C3=#REF! already shows/) });
    expect(writesTo(calls)).toEqual([]);
    expect(await backups()).toEqual([]);

    file.cells.delete("'Supplements'!C3");
    const converted = await convert(api);
    expect(converted, converted.message).toMatchObject({ ok: true });
  });

  it("refuses with nothing written when the backup cannot be saved", async () => {
    await linkSheet();
    const { api, calls, file } = fakeGoogle();
    const broken: BackupWriter = async () => Promise.reject(new Error("db down"));
    expect(await convert(api, clientId, broken)).toMatchObject({ ok: false, sheetChanged: false, message: "The backup could not be saved, so nothing was written to the sheet (db down)." });
    expect(writesTo(calls)).toEqual([]);
    expect(titles(file)).toContain(COACHING_TAB);
    expect(await backups()).toEqual([]);
    await expectNothingRecorded();
  });

  it("leaves the backup out of the message when the database refuses its row", async () => {
    await linkSheet();
    const { api, calls } = fakeGoogle();
    // A real query failure: the row names a client that does not exist (its foreign key), and drizzle's error quotes the backup.
    const misfiled: BackupWriter = (backup, now) => dbBackupWriter(db)({ ...backup, clientId: "00000000-0000-4000-8000-000000000000" }, now);
    const result = await convert(api, clientId, misfiled);
    expect(result).toMatchObject({ ok: false, sheetChanged: false, message: expect.stringMatching(/^The backup could not be saved, so nothing was written to the sheet \(a database query failed \(23503\); nothing more is shown/) });
    expect(JSON.stringify(result)).not.toMatch(/coach note|Failed query|sheet-conversion-backup|client-file-1/);
    expect(writesTo(calls)).toEqual([]);
    expect(await backups()).toEqual([]);
  });

  it("will not write a backup inside a transaction, where it would commit only after the sheet is written", async () => {
    await db.transaction(async (tx) => {
      expect(() => dbBackupWriter(tx)).toThrow(/not inside a transaction/);
    });
  });

  it("commits the backup row before the batch is sent, so a later failure never takes it with it", async () => {
    await linkSheet();
    let rowsAtBatch = -1;
    const { api } = fakeGoogle({ failBatch: true });
    const watching: GoogleApi = async (method, url, body) => {
      if (url.endsWith(":batchUpdate")) rowsAtBatch = (await backups()).length;
      return api(method, url, body);
    };
    const result = await convert(watching);
    expect(rowsAtBatch).toBe(1);
    expect(result).toMatchObject({ ok: false, sheetChanged: true });
    if (result.ok) return;
    expect((await backups()).map((b) => b.id)).toEqual([result.backupId]);
  });

  it("keeps the backup and names it when the sheet is converted but the recording fails", async () => {
    await linkSheet();
    // The database refuses the recording transaction only, after the backup is saved and Google has applied the batch.
    const failing = new Proxy(db, { get: (target, key) => (key === "transaction" ? async () => Promise.reject(new Error("connection lost")) : Reflect.get(target, key)) });
    const { api, file } = fakeGoogle();
    const result = await convertClientSheet(failing, async () => api, clientId, DEMO_NOW, { saveBackup: dbBackupWriter(db) });
    expect(result).toMatchObject({ ok: false, sheetChanged: true, message: expect.stringMatching(/converted and shows plan v\d+, but the app could not record that \(connection lost\)\. The backup is saved in the app as sheet backup [0-9a-f-]{36} /) });
    expect(titles(file)).not.toContain(COACHING_TAB);
    if (result.ok) return;
    const [saved] = await backups();
    expect(saved.id).toBe(result.backupId);
    expect((saved.data as ConversionBackup).coaching.entered.length).toBeGreaterThan(0);
    await expectNothingRecorded();
  });

  it("says the batch failed, names the backup and records nothing when the batch throws", async () => {
    await linkSheet();
    const { api, file } = fakeGoogle({ failBatch: true });
    const result = await convert(api);
    expect(result).toMatchObject({ ok: false, sheetChanged: true, message: expect.stringMatching(/conversion request failed \(POST batchUpdate -> 500\).*The backup is saved in the app as sheet backup [0-9a-f-]{36} \(Version history in the sheet is the full restore\)\. Nothing was recorded\./) });
    expect(titles(file)).toContain(COACHING_TAB);
    await expectNothingRecorded();
  });

  it("says a batch our side timed out may still have been applied, and how to check, naming the backup", async () => {
    await linkSheet();
    // What fetch throws when callSignal's AbortSignal.timeout fires.
    const result = await convert(fakeGoogle({ failBatch: new DOMException("The operation was aborted due to timeout", "TimeoutError") }).api);
    expect(result).toMatchObject({
      ok: false,
      sheetChanged: true,
      message: expect.stringMatching(/^The conversion request timed out, so Google may still have applied it\. Press Check: if it says the sheet is already converted, press Update sheet to record it; otherwise nothing changed and you can try again\. The backup is saved in the app as sheet backup [0-9a-f-]{36} /),
    });
    expect(result.ok ? "" : result.message).not.toContain("most likely unchanged");
    await expectNothingRecorded();
    expect(isTimeout(Object.assign(new Error("fetch failed"), { cause: new DOMException("aborted", "AbortError") }))).toBe(true);
    expect(isTimeout(new Error("POST batchUpdate -> 500"))).toBe(false);
  });

  it("says the sheet was converted, names the backup and records nothing when the read-back fails", async () => {
    await linkSheet();
    const result = await convert(fakeGoogle({ afterBatch: (file) => file.cells.set("'High Day'!C21", "stale") }).api);
    expect(result).toMatchObject({ ok: false, sheetChanged: true, message: expect.stringMatching(/converted but did not pass its read-back check \(1 problem: High Day!C21 reads back "stale".*The backup is /) });
    if (result.ok) return;
    expect(result.backupId).toBeDefined();
    expect(result.problems).toHaveLength(1);
    await expectNothingRecorded();
  });

  it("fails the read-back on a formula left with a lost reference, even one that shows no error", async () => {
    await linkSheet();
    const result = await convert(fakeGoogle({ afterBatch: (file) => file.cells.set("'Supplements'!C3", { formula: '=IFERROR(#REF!+1,"")', value: "" }) }).api);
    expect(result).toMatchObject({ ok: false, sheetChanged: true, problems: ["Supplements!C3 holds a formula with a lost reference (#REF!)"] });
    await expectNothingRecorded();
  });

  it("does not run while an update for the same client is running, and the other way round", async () => {
    await linkSheet();
    const gated = (api: GoogleApi) => {
      let open!: () => void;
      const gate = new Promise<void>((resolve) => (open = resolve));
      const slow: GoogleApi = async (method, url, body) => {
        await gate;
        return api(method, url, body);
      };
      return { slow, open };
    };
    const { api } = fakeGoogle();
    const c = gated(api);
    const converting = convert(c.slow);
    expect(await updateClientSheet(db, async () => api, clientId, DEMO_NOW)).toEqual({ ok: false, message: "A sheet write for this client is already running." });
    expect(await convert(api)).toMatchObject({ ok: false, message: "A sheet write for this client is already running." });
    c.open();
    expect(await converting).toMatchObject({ ok: true });

    // A conversion is refused while an update runs; the update then goes through on the converted file.
    const u = gated(api);
    const updating = updateClientSheet(db, async () => u.slow, clientId, DEMO_NOW);
    expect(await convert(api)).toMatchObject({ ok: false, sheetChanged: false, message: "A sheet write for this client is already running." });
    u.open();
    const updated = await updating;
    expect(updated, updated.message).toMatchObject({ ok: true });
  });
});

type DriveFake = { file?: FakeSheetFile; permissions?: unknown[]; failCopy?: boolean; failPermissions?: boolean; failBatch?: boolean; failDelete?: boolean; afterBatch?: (file: FakeSheetFile) => void };

/**
 * A fake Google holding the client's hand-built file as `FILE` and each Drive copy made of it as "copy1", "copy2"
 * and so on (with the folder each went into). It answers what `fakeGoogle` does for whichever file a call names,
 * plus a copy's permissions and deletion, and throws on anything else.
 */
function fakeDrive(opts: DriveFake = {}) {
  const files = new Map<string, FakeSheetFile>([[FILE, opts.file ?? fakeHandBuiltFile()]]);
  const copies: { id: string; name: string; parents: string[] }[] = [];
  const calls: { method: string; url: string; id: string }[] = [];
  const api: GoogleApi = async (method, url, body) => {
    const id = /\/(?:files|spreadsheets)\/([^/:?]+)/.exec(url)?.[1] ?? "";
    calls.push({ method, url, id });
    const file = files.get(id);
    if (!file) throw new Error(`fake: no file ${id}`);
    if (method === "DELETE") {
      if (opts.failDelete) throw new Error("delete failed");
      files.delete(id);
      return {};
    }
    if (method === "POST" && url.includes("/copy?")) {
      if (opts.failCopy) throw new Error("POST copy -> 403");
      const copy = `copy${files.size}`;
      files.set(copy, copyFakeFile(file));
      copies.push({ id: copy, ...(body as { name: string; parents: string[] }) });
      return { id: copy };
    }
    if (method === "POST" && url.endsWith(":batchUpdate")) {
      if (opts.failBatch) throw new Error("POST batchUpdate -> 500");
      applyBatchUpdate(file, (body as { requests: unknown }).requests);
      opts.afterBatch?.(file);
      return {};
    }
    if (method !== "GET") throw new Error(`fake: unexpected ${method} ${url}`);
    if (url.includes("/permissions") && opts.failPermissions) throw new Error("GET permissions -> 500");
    if (url.includes("/permissions")) return { permissions: opts.permissions ?? [{ type: "user", role: "owner", emailAddress: "owner@example.com" }] };
    const query = new URL(url).searchParams;
    if (url.includes("values:batchGet")) return { valueRanges: query.getAll("ranges").map((r) => ({ values: readFakeFile(file, r, query.get("valueRenderOption")) })) };
    if (url.includes("rowMetadata")) return readRowVisibility(url, (tab, row) => file.hiddenRows?.has(rowKey(tab, row)) ?? false);
    return fakeFileMeta(file, url.includes("includeGridData"), query.get("fields")?.includes("formulaValue"));
  };
  return { api, calls, files, copies };
}

describe("convertSheetCopy", () => {
  const trial = (api: GoogleApi, id = clientId) => convertSheetCopy(db, async () => api, id, DEMO_NOW, { folderId: "private-folder", allowedEmails: ["bot@example.com"] });
  const sheetAudits = async () => (await db.select().from(schema.auditLog)).filter((a) => a.action.startsWith("sheet."));

  it("refuses without signing in to Google when there is no sheet, no saved plan, or no client", async () => {
    let signIns = 0;
    const run = (id: string) => convertSheetCopy(db, async () => (signIns++, fakeDrive().api), id, DEMO_NOW, { folderId: "private-folder" });
    expect(await run(clientId)).toMatchObject({ ok: false, kept: false, message: "This client has no linked sheet to copy." });
    expect(await run(noPlanId)).toMatchObject({ ok: false, message: "Save a plan first; the converted copy is written from it." });
    expect(await run("not-an-id")).toMatchObject({ ok: false, message: "That client no longer exists." });
    expect(signIns).toBe(0);
  });

  it("converts a private copy and keeps it, leaving the client's sheet, the database and the stored backups untouched", async () => {
    await linkSheet();
    const original = fakeHandBuiltFile();
    const { api, calls, files, copies } = fakeDrive();
    const result = await trial(api);
    expect(result, result.message).toMatchObject({ ok: true, copyId: "copy1" });
    if (!result.ok) return;

    // One copy, into the private folder, named without the client's name.
    const { displayName } = await clientRow();
    expect(copies).toEqual([{ id: "copy1", name: result.name, parents: ["private-folder"] }]);
    expect(result.name).toMatch(/^CONVERSION TRIAL COPY \(delete me\) 2026-\d\d-\d\d [0-9a-f]{4}$/);
    expect(result.name).not.toContain(displayName);
    expect(result.message).not.toContain(displayName);

    // The client's sheet was only read for its "Allow access" (to pass on) and copied: no other call names it, and it is as it was.
    expect(calls.filter((c) => c.id === FILE).map((c) => c.method)).toEqual(["GET", "POST"]);
    expect(calls.find((c) => c.id === FILE)!.url).toMatch(/\?fields=properties\(importFunctionsExternalUrlAccessAllowed\)$/);
    expect(files.get(FILE)).toEqual(original);

    // The copy is an app-made client file, kept; its sharing was checked before the conversion wrote it (a source with "Allow access" would pass that on first, see `copyFile`; this one has none).
    const copy = files.get("copy1")!;
    expect(titles(copy)).toEqual([...CLIENT_TABS]);
    expect(copy).toMatchObject({ timeZone: "Etc/UTC", locale: "en_US" });
    const batchAt = calls.findIndex((c) => c.url.endsWith(":batchUpdate"));
    expect(calls.findIndex((c) => c.url.includes("/permissions"))).toBeLessThan(batchAt);
    expect(calls.filter((c) => c.method !== "GET").map((c) => c.method)).toEqual(["POST", "POST"]);

    await expectNothingRecorded();
    expect(await sheetAudits()).toEqual([]);
    expect(await backups()).toEqual([]);
  });

  it("deletes a copy that is shared beyond its owner and the allowed account, saying how many, not who", async () => {
    await linkSheet();
    const permissions = [{ type: "user", role: "owner", emailAddress: "owner@example.com" }, { type: "user", role: "writer", emailAddress: "bot@example.com" }, { type: "user", role: "reader", emailAddress: "someone@example.com" }];
    const { api, calls, files } = fakeDrive({ permissions });
    const result = await trial(api);
    expect(result).toMatchObject({ ok: false, kept: false, message: "The copy is shared with 1 account beyond its owner (the folder it sits in is shared), so it was not converted. The copy was deleted." });
    expect(result.message).not.toContain("someone@");
    expect([...files.keys()]).toEqual([FILE]);
    expect(calls.some((c) => c.url.endsWith(":batchUpdate"))).toBe(false);
  });

  it("deletes the copy when the dry run finds a blocker, and gives the blockers", async () => {
    await linkSheet();
    const file = fakeHandBuiltFile();
    file.cells.set("'Dashboard'!A1", { formula: "=Coaching!I20" });
    const { api, calls, files } = fakeDrive({ file });
    const result = await trial(api);
    expect(result).toMatchObject({ ok: false, kept: false, message: expect.stringMatching(/^The copy was not converted: The sheet cannot be converted as it is.* The copy was deleted\.$/) });
    expect(result.ok ? [] : result.problems).toEqual(['formulas that read "Coaching" (deleted) in cells the app\'s formula table does not have on "Dashboard" (1 cell): A1']);
    expect([...files.keys()]).toEqual([FILE]);
    expect(calls.some((c) => c.url.endsWith(":batchUpdate"))).toBe(false);
  });

  it("names the copy to delete by hand when a refused copy cannot be deleted", async () => {
    await linkSheet();
    const file = fakeHandBuiltFile();
    file.cells.set("'Dashboard'!A1", { formula: "=Coaching!I20" });
    const result = await trial(fakeDrive({ file, failDelete: true }).api);
    expect(result).toMatchObject({ ok: false, kept: true, batchSent: false, foundPrivate: true, copyId: "copy1", message: expect.stringMatching(/The copy could not be deleted; delete the file named "CONVERSION TRIAL COPY .*" in the private Drive folder by hand\.$/) });
  });

  it("says a copy it could not delete may be shared when it is shared, or when its sharing could not be read", async () => {
    await linkSheet();
    const shared = fakeDrive({ failDelete: true, permissions: [{ type: "anyone", role: "reader" }] });
    expect(await trial(shared.api)).toMatchObject({ ok: false, kept: true, batchSent: false, foundPrivate: false, copyId: "copy1", message: expect.stringMatching(/shared with 1 account.*delete the file named ".*" in the private Drive folder by hand\. It may be shared, so do that now\.$/) });
    expect(shared.calls.some((c) => c.url.endsWith(":batchUpdate"))).toBe(false);

    const unread = fakeDrive({ failDelete: true, failPermissions: true });
    expect(await trial(unread.api)).toMatchObject({ ok: false, kept: true, batchSent: false, foundPrivate: false, copyId: "copy1", message: expect.stringMatching(/could not be read, so it was not converted \(GET permissions -> 500\).*It may be shared, so do that now\.$/) });
    expect(unread.calls.some((c) => c.url.endsWith(":batchUpdate"))).toBe(false);

    // When the delete works, an unreadable copy is simply gone.
    const gone = fakeDrive({ failPermissions: true });
    expect(await trial(gone.api)).toMatchObject({ ok: false, kept: false, message: expect.stringMatching(/The copy was deleted\.$/) });
    expect([...gone.files.keys()]).toEqual([FILE]);
  });

  it("makes nothing when the sheet cannot be copied", async () => {
    await linkSheet();
    const { api, calls, files } = fakeDrive({ failCopy: true });
    const result = await trial(api);
    expect(result).toMatchObject({ ok: false, kept: false, batchSent: false, message: "The sheet could not be copied, so nothing was made or written (POST copy -> 403)." });
    expect(result.ok ? "" : result.copyId).toBeUndefined();
    expect([...files.keys()]).toEqual([FILE]);
    expect(calls.map((c) => c.method)).toEqual(["GET", "POST"]);
  });

  it("keeps the copy and says so when the batch fails or the read-back does not pass", async () => {
    await linkSheet();
    const failed = fakeDrive({ failBatch: true });
    expect(await trial(failed.api)).toMatchObject({ ok: false, kept: true, batchSent: true, foundPrivate: true, copyId: "copy1", message: expect.stringMatching(/conversion request for the copy failed \(POST batchUpdate -> 500\).*The copy is kept in the private Drive folder as "CONVERSION TRIAL COPY/) });
    expect([...failed.files.keys()]).toEqual([FILE, "copy1"]);

    const stale = fakeDrive({ afterBatch: (file) => file.cells.set("'High Day'!C21", "stale") });
    const result = await trial(stale.api);
    expect(result).toMatchObject({ ok: false, kept: true, copyId: "copy1", message: expect.stringMatching(/copy was converted but did not pass its read-back check \(1 problem: High Day!C21 reads back "stale"/) });
    expect(result.ok ? [] : result.problems).toHaveLength(1);
    expect([...stale.files.keys()]).toEqual([FILE, "copy1"]);
    await expectNothingRecorded();
  });
});
