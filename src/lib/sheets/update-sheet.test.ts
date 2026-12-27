import { desc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyMigrations } from "../../db/migrate-sql";
import { seedDemo } from "../../db/seed-demo";
import * as schema from "../../db/schema";
import { DEMO_NOW } from "../demo";
import { type Plan, WEEKDAYS, blankSupplements, blankTraining, withDefaults } from "../plan/types";
import { gridRange } from "./a1";
import type { GoogleApi } from "./google-api-type";
import { clientFileWritesFor } from "./client-writes";
import { CLIENT_PROTECTION, type ClientTab, type ProtectedRange, protectionProblems } from "./protection";
import { type FakeCell, type FakeTab, appProtectionRule, applyCellWrites, applyProtectionRequest, asReadBack, fakeTabRules, managedFormulaCells, readGrid, readRowVisibility, renderCell, rowKey } from "./test-grid";
import { type ConditionalFormatRule, HIGHLIGHT_MARKER } from "./highlight";
import { updateClientSheet } from "./update-sheet";
import { testPg } from "../../db/test-pg";

// The real module, with `clientFileWritesFor` wrapped so one test can hand the update writes it must refuse.
vi.mock("./client-writes", async (importOriginal) => {
  const real = await importOriginal<typeof import("./client-writes")>();
  return { ...real, clientFileWritesFor: vi.fn(real.clientFileWritesFor) };
});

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
  // A client of its own with a sheet but no plan, so that case is always tested whatever the demo seed holds.
  [{ id: noPlanId }] = await db
    .insert(schema.clients)
    .values({ displayName: "No Plan", timezone: "America/New_York", sheetFileId: "client-file-2" })
    .returning({ id: schema.clients.id });
  return () => pg.close();
});

const TABS = ["Dashboard", "Daily Tracker", "High Day", "Low Day", "Training Plan", "Logbook", "Supplements", "Refeed Day", "Food Swaps"];
const FILE = "client-file-1";
const OWNER = "coach@example.com";

const linkSheet = (id = FILE) => db.update(schema.clients).set({ sheetFileId: id }).where(eq(schema.clients.id, clientId));
const clientRow = async () => (await db.select().from(schema.clients).where(eq(schema.clients.id, clientId)))[0];
const audits = () => db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "sheet.update"));
const update = (api: GoogleApi, id = clientId, on: typeof db = db) => updateClientSheet(on, async () => api, id, DEMO_NOW);

type Fake = {
  tabs?: string[]; readBack?: "ok" | "wrong"; errorsBefore?: unknown[][]; errorsAfter?: unknown[][]; shared?: boolean;
  timeZone?: string; locale?: string; before?: Record<string, FakeCell>; after?: Record<string, FakeCell>;
  failRead?: boolean; failWrite?: boolean; failMetaRead?: number; hiddenRows?: string[]; ignoreShownRows?: boolean;
  rules?: (tab: FakeTab) => ProtectedRange[]; afterRules?: (tabs: FakeTab[]) => void; owners?: unknown[]; trashed?: boolean; writeError?: string;
  highlights?: Record<string, ConditionalFormatRule[]>; beforeHighlights?: (rules: Record<string, ConditionalFormatRule[]>) => void; afterHighlights?: (rules: Record<string, ConditionalFormatRule[]>) => void;
};

/**
 * Applies a batch's conditional-format request to `rules` (by tab title) as Google would: a delete takes the rule at
 * its index out, an add puts the rule in at its index. Returns whether the request was one; throws on a bad index.
 */
function applyConditionalFormatRequest(rules: Record<string, ConditionalFormatRule[]>, titleOf: (sheetId: number) => string, request: Record<string, unknown>): boolean {
  if ("deleteConditionalFormatRule" in request) {
    const { sheetId, index } = request.deleteConditionalFormatRule as { sheetId: number; index: number };
    const tab = (rules[titleOf(sheetId)] ??= []);
    if (!(index >= 0 && index < tab.length)) throw new Error(`fake: no conditional format ${index} on sheet ${sheetId}`);
    tab.splice(index, 1);
    return true;
  }
  if ("addConditionalFormatRule" in request) {
    const { index, rule } = request.addConditionalFormatRule as { index: number; rule: ConditionalFormatRule };
    const sheetId = rule.ranges?.[0]?.sheetId ?? 0;
    if (!rule.ranges?.every((r) => r.sheetId === sheetId)) throw new Error("fake: a conditional format's ranges must share a sheet");
    const tab = (rules[titleOf(sheetId)] ??= []);
    if (!(index >= 0 && index <= tab.length)) throw new Error(`fake: cannot add a conditional format at ${index}`);
    // As Google reads it back: every 0 left out of a range.
    const ranges = rule.ranges.map((r) => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== 0)));
    tab.splice(index, 0, { ...structuredClone(rule), ranges });
    return true;
  }
  return false;
}

/**
 * A fake Google holding one existing client file: the nine client tabs with a formula in every managed cell, in the
 * en_US locale. It applies a batchUpdate's cell writes and answers reads by render option (a formula cell gives its
 * text for FORMULA and a computed stand-in otherwise). `before` changes cells of the file as it is before the write
 * (undefined empties one) and `after` changes them once the write has landed, both by key ("'Tab'!B5");
 * `readBack: "wrong"` makes every written cell read back as "stale". `errorsBefore`/`errorsAfter` are what the
 * Dashboard tab shows (as a grid) before and after the write; `shared` adds a client permission;
 * `failRead`/`failWrite` make every read or the write throw; `failMetaRead` makes only that one (counted from 1) of
 * the file's metadata reads throw. `hiddenRows` are rows the file hides (by `rowKey`), which a request that shows
 * them unhides unless `ignoreShownRows`. Each tab's protection is the app's rule (see `appProtectionRule`) unless
 * `rules` gives it others; the batch's protection requests change it, and `afterRules` then changes it again. The
 * file's owner is the coaching account, `OWNER`, unless `owners` says otherwise, and it is in the trash only when `trashed` says so.
 */
function fakeGoogle(opts: Fake = {}) {
  const calls: { method: string; url: string; body?: unknown }[] = [];
  const grid = managedFormulaCells();
  const put = (key: string, value: FakeCell) => (value === undefined ? grid.delete(key) : grid.set(key, value));
  for (const [key, value] of Object.entries(opts.before ?? {})) put(key, value);
  const written = new Map<string, unknown>();
  const hidden = new Set(opts.hiddenRows ?? []);
  const tabs: FakeTab[] = (opts.tabs ?? TABS).map((title, i) => {
    const tab = { sheetId: i, title };
    return { ...tab, rules: opts.rules ? opts.rules(tab) : TABS.includes(title) ? [appProtectionRule({ sheetId: i, title: title as ClientTab }, OWNER)] : [] };
  });
  const highlights: Record<string, ConditionalFormatRule[]> = structuredClone(opts.highlights ?? {});
  let wrote = false;
  let metaReads = 0;
  const api: GoogleApi = async (method, url, body) => {
    calls.push({ method, url, body });
    if (method === "DELETE") return {};
    if (method === "POST" && url.endsWith(":batchUpdate")) {
      if (opts.failWrite) throw new Error(opts.writeError ?? "POST batchUpdate -> 500");
      wrote = true;
      opts.beforeHighlights?.(highlights);
      const cellRequests = (body as { requests: Record<string, unknown>[] }).requests
        .filter((r) => !applyProtectionRequest(tabs, r))
        .filter((r) => !applyConditionalFormatRequest(highlights, (id) => tabs[id].title, r));
      opts.afterRules?.(tabs);
      opts.afterHighlights?.(highlights);
      applyCellWrites(cellRequests, (sheetId) => (opts.tabs ?? TABS)[sheetId], (key, value) => {
        written.set(key, value);
        put(key, value);
      }, (tab, row) => {
        if (!opts.ignoreShownRows) hidden.delete(rowKey(tab, row));
      });
      for (const [key, value] of Object.entries(opts.after ?? {})) put(key, value);
      return {};
    }
    if (method === "GET" && opts.failRead) throw new Error("GET -> 503");
    if (url.includes("fields=owners")) return { owners: opts.owners ?? [{ emailAddress: OWNER, me: true }], trashed: opts.trashed ?? false };
    if (url.includes("/permissions")) {
      return { permissions: [{ type: "user", role: "owner", emailAddress: "coach@example.com" }, ...(opts.shared ? [{ type: "user", role: "writer", emailAddress: "client@example.com" }] : [])] };
    }
    if (url.includes("values:batchGet")) {
      const query = new URL(url).searchParams;
      const render = query.get("valueRenderOption");
      return {
        valueRanges: query.getAll("ranges").map((r) => {
          if (r === "'Dashboard'") return { values: (wrote ? opts.errorsAfter : opts.errorsBefore) ?? [] };
          return { values: readGrid(r, (k) => (opts.readBack === "wrong" && written.has(k) ? "stale" : renderCell(grid.get(k), render))) };
        }),
      };
    }
    if (url.includes("rowMetadata")) return readRowVisibility(url, (tab, row) => hidden.has(rowKey(tab, row)));
    if (method === "GET") {
      if (++metaReads === opts.failMetaRead) throw new Error("GET meta -> 503");
      return {
        properties: { timeZone: opts.timeZone ?? "Etc/UTC", locale: opts.locale ?? "en_US" },
        sheets: tabs.map((tab) => ({ properties: { sheetId: tab.sheetId, title: tab.title }, protectedRanges: fakeTabRules(tab).map(asReadBack), conditionalFormats: structuredClone(highlights[tab.title] ?? []) })),
      };
    }
    return {};
  };
  return { api, calls, written, hidden, tabs, highlights };
}

type Call = { method: string; url: string; body?: unknown };
const isMetaRead = (c: Call) => c.method === "GET" && c.url.includes("sheets.googleapis.com") && !c.url.includes("values:batchGet") && !c.url.includes("rowMetadata");
/** The protection requests of the calls' batches, as their kinds in order. */
const protectionSent = (calls: Call[]) =>
  calls.filter((c) => c.method === "POST").flatMap((c) => (c.body as { requests: Record<string, unknown>[] }).requests).map((r) => Object.keys(r)[0]).filter((k) => k.endsWith("ProtectedRange"));
/** The ranges the calls asked for with a render option, in order. */
const asked = (calls: Call[], render: string) =>
  calls.filter((c) => c.url.includes("values:batchGet") && new URL(c.url).searchParams.get("valueRenderOption") === render).flatMap((c) => new URL(c.url).searchParams.getAll("ranges"));

/** The tab titles a batch writes formulas to, each with how many, from the fake's tab list (sheet id = position). */
function formulaTabs(requests: unknown, tabs: readonly string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const r of requests as { updateCells?: { range: { sheetId: number }; rows: { values: { userEnteredValue?: { formulaValue?: string } }[] }[] } }[]) {
    if (!r.updateCells) continue;
    if (r.updateCells.rows[0].values[0].userEnteredValue?.formulaValue !== undefined) counts[tabs[r.updateCells.range.sheetId]] = (counts[tabs[r.updateCells.range.sheetId]] ?? 0) + 1;
  }
  return counts;
}

/** Calls that would copy, delete, trash or reshare a file; the update path must never make one. */
const destructive = (calls: { method: string; url: string; body?: unknown }[]) =>
  calls.filter((c) => c.method === "DELETE" || c.url.includes("/copy") || (c.url.includes("/permissions") && c.method !== "GET") || (c.url.includes("googleapis.com/drive") && c.method !== "GET"));

const expectNothingRecorded = async () => {
  const row = await clientRow();
  expect(row.sheetPlanVersion).toBeNull();
  expect(row.sheetWrittenAt).toBeNull();
  expect(await audits()).toHaveLength(0);
};

describe("updateClientSheet", () => {
  it("refuses without signing in to Google when there is no sheet, no saved plan, or no client", async () => {
    let signIns = 0;
    const { api, calls } = fakeGoogle();
    const run = (id: string) => updateClientSheet(db, async () => (signIns++, api), id, DEMO_NOW);
    expect(await run(clientId)).toMatchObject({ ok: false, message: expect.stringMatching(/Make the draft first/) });
    expect(await run(noPlanId)).toMatchObject({ ok: false, message: expect.stringMatching(/Save a plan first/) });
    expect(await run("not-an-id")).toEqual({ ok: false, message: "That client no longer exists." });
    expect(signIns).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it("refuses writes that break the client-file rules before any Google sign-in", async () => {
    await linkSheet();
    const connect = vi.fn(async () => fakeGoogle().api);
    vi.mocked(clientFileWritesFor).mockResolvedValueOnce({ Coaching: { B5: 1800 } });
    await expect(updateClientSheet(db, connect, clientId, DEMO_NOW)).rejects.toThrow(/^cannot build the sheet write: writes to coach-only tab "Coaching"$/);
    vi.mocked(clientFileWritesFor).mockResolvedValueOnce({ "High Day": { A1: "x" } });
    await expect(updateClientSheet(db, connect, clientId, DEMO_NOW)).rejects.toThrow(/High Day!A1 is not a cell the app may write/);
    // Writes that are fine cell by cell but leave a managed formula out, or hold nothing at all.
    const { clientFileWritesFor: realWrites } = await vi.importActual<typeof import("./client-writes")>("./client-writes");
    vi.mocked(clientFileWritesFor).mockImplementationOnce(async (...args) => {
      const writes = await realWrites(...args);
      delete writes.Dashboard.I5;
      return writes;
    });
    await expect(updateClientSheet(db, connect, clientId, DEMO_NOW)).rejects.toThrow(/^cannot build the sheet write: 1 managed formula cell is not written as a formula: Dashboard!I5$/);
    vi.mocked(clientFileWritesFor).mockResolvedValueOnce({});
    await expect(updateClientSheet(db, connect, clientId, DEMO_NOW)).rejects.toThrow(/316 managed formula cells are not written as a formula/);
    expect(connect).not.toHaveBeenCalled();
    await expectNothingRecorded();
    // The client is free again afterwards, and the real writes go through.
    expect(await update(fakeGoogle().api)).toMatchObject({ ok: true });
  });

  it.each([["Plan"], ["Coaching"], ["Coach - Food Menu"]])("refuses without writing when the file has a %s tab", async (extra) => {
    await linkSheet();
    const { api, calls } = fakeGoogle({ tabs: [...TABS, extra] });
    expect(await update(api)).toMatchObject({ ok: false, message: expect.stringMatching(new RegExp(`nothing was written.*unexpected tab "${extra}"`)) });
    expect(calls.every((c) => c.method === "GET")).toBe(true);
    await expectNothingRecorded();
  });

  it.each<[string, Fake, string]>([
    ["a client tab is missing", { tabs: TABS.filter((t) => t !== "Logbook") }, 'missing tab "Logbook"'],
    ["the time zone is wrong", { timeZone: "America/New_York" }, "the file time zone is America/New_York, not Etc/UTC"],
    ["the locale is wrong", { locale: "en_GB" }, "the file locale is en_GB, not en_US"],
    ["a managed cell holds a plain value", { before: { "'Dashboard'!I5": "Monday" } }, "(1 problem: Dashboard!I5 must hold a formula the app manages but holds a plain value)"],
    ["a managed cell on a formula-only tab is empty", { before: { "'Logbook'!NH3": undefined } }, "(1 problem: Logbook!NH3 must hold a formula the app manages but is empty)"],
    ["the file already shows #REF!", { errorsBefore: [["ok", "#REF!"]] }, "Dashboard!R1C2=#REF! already shows a lost reference"],
  ])("refuses without writing when %s", async (_, opts, problem) => {
    await linkSheet();
    const { api, calls } = fakeGoogle(opts);
    const result = await update(api);
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining("nothing was written") });
    expect(result.message).toContain(problem);
    // Only a managed cell that lost its formula has a way out the coach can take in the sheet itself.
    expect(result.message.includes("Restore the cell from Version history (File > Version history in the sheet), then press Update sheet again.")).toBe(problem.includes("must hold a formula"));
    expect(calls.every((c) => c.method === "GET")).toBe(true);
    await expectNothingRecorded();
  });

  it("refuses without writing when a read before the write throws", async () => {
    await linkSheet();
    const { api, calls } = fakeGoogle({ failRead: true });
    expect(await update(api)).toMatchObject({ ok: false, message: expect.stringMatching(/could not be read, so nothing was written \(GET -> 503\)/) });
    expect(calls.every((c) => c.method === "GET")).toBe(true);
    await expectNothingRecorded();
  });

  it("reads the file's metadata once before writing, and says nothing was written when that read throws", async () => {
    await linkSheet();
    const { api, calls } = fakeGoogle();
    expect(await update(api)).toMatchObject({ ok: true });
    const write = calls.findIndex((c) => c.method === "POST");
    expect(calls.slice(0, write).filter(isMetaRead)).toHaveLength(1);
    // The managed cells are read as typed before the write, one range per tab that has them.
    expect(asked(calls.slice(0, write), "FORMULA")).toEqual(["'Dashboard'!A2:AB53", "'Daily Tracker'!A3:J421", "'High Day'!C1:Z96", "'Low Day'!C1:Z96", "'Refeed Day'!C1:Z96", "'Training Plan'!A1:N92", "'Logbook'!NH1:NH7"]);

    const failing = fakeGoogle({ failMetaRead: 1 });
    expect(await update(failing.api)).toMatchObject({ ok: false, message: expect.stringMatching(/could not be read, so nothing was written \(GET meta -> 503\)/) });
    expect(failing.calls.every((c) => c.method === "GET")).toBe(true);
  });

  it("writes the plan into the same file, records the version, time and an audit row, and copies, deletes and shares nothing", async () => {
    await linkSheet();
    const { api, calls } = fakeGoogle();
    const result = await update(api);
    const [pv] = await db.select().from(schema.planVersions).where(eq(schema.planVersions.clientId, clientId)).orderBy(desc(schema.planVersions.version)).limit(1);
    expect(result).toMatchObject({ ok: true, fileId: FILE, planVersion: pv.version, message: expect.stringMatching(new RegExp(`^Sheet updated to plan v${pv.version}\\.`)) });
    const write = calls.find((c) => c.method === "POST")!;
    expect(write.url.endsWith(`/${FILE}:batchUpdate`)).toBe(true);
    const { requests } = write.body as { requests: Record<string, unknown>[] };
    expect(requests.length).toBeGreaterThan(0);
    // Cell writes, then the rows the demo programme's training days need shown; nothing else.
    expect(requests.every((r) => ["updateCells", "updateDimensionProperties"].includes(Object.keys(r).join()))).toBe(true);
    expect(requests.findIndex((r) => "updateDimensionProperties" in r)).toBe(requests.length - 10);
    // The managed formulas go to the client tabs.
    expect(formulaTabs(requests, TABS)).toEqual({ Dashboard: 135, "Daily Tracker": 57, "High Day": 32, "Low Day": 32, "Refeed Day": 32, "Training Plan": 21, Logbook: 7 });
    // After the write every tab that was sent formulas is read back as typed, the formula-only ones included.
    const readBack = asked(calls.slice(calls.indexOf(write)), "FORMULA");
    expect(readBack.map((r) => r.split("!")[0])).toEqual(["'High Day'", "'Low Day'", "'Refeed Day'", "'Training Plan'", "'Dashboard'", "'Daily Tracker'", "'Logbook'"]);
    expect(readBack).toEqual(expect.arrayContaining(["'Logbook'!NH1:NH7", "'Training Plan'!A1:N102"]));
    expect(calls.filter((c) => c.method !== "GET")).toHaveLength(1);
    expect(destructive(calls)).toEqual([]);
    expect(calls.some((c) => c.url.includes("/permissions"))).toBe(false);
    const row = await clientRow();
    expect(row.sheetFileId).toBe(FILE);
    expect(row.sheetPlanVersion).toBe(pv.version);
    expect(row.sheetWrittenAt).toEqual(DEMO_NOW);
    const audit = await audits();
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ entity: "client", entityId: clientId, meta: { planVersion: pv.version } });
  });

  it("says when the start date was left out, and writes a half-hour time-zone shift without a note", async () => {
    await linkSheet();
    await db.update(schema.clients).set({ timezone: "Asia/Kolkata", startDate: null }).where(eq(schema.clients.id, clientId));
    const { api, written } = fakeGoogle();
    const result = await update(api);
    expect(result).toMatchObject({ ok: true, message: expect.stringMatching(/^Sheet updated to plan v\d+\. No highlights: no plan was saved before the last check-in\. Note: .*the start date is blank on the sheet: no start date is set\.$/) });
    expect(result.message).not.toMatch(/time-zone|S12/);
    expect(written.get("'Daily Tracker'!I3")).toEqual({ formula: '=IF((INT(NOW()+(5.5)/24))="","",(INT(NOW()+(5.5)/24)))' });
    expect(written.get("'Daily Tracker'!C3")).toEqual({ formula: '=IF(("")="","",(""))' });
  });

  it("says when there is no check-in schedule, and nothing when the setup is complete", async () => {
    await linkSheet();
    await db.update(schema.clients).set({ startDate: "2026-09-07", showDate: "2027-05-01" }).where(eq(schema.clients.id, clientId));
    const complete = await update(fakeGoogle().api);
    expect(complete).toMatchObject({ ok: true, message: expect.stringMatching(/^Sheet updated to plan v\d+\. No highlights: no plan was saved before the last check-in\.$/) });
    await db.delete(schema.checkinSchedules).where(eq(schema.checkinSchedules.clientId, clientId));
    const { api, written } = fakeGoogle();
    expect(await update(api)).toMatchObject({ ok: true, message: expect.stringMatching(/Note: the check-in day is blank on the sheet: no check-in schedule is set\.$/) });
    expect(written.get("'Dashboard'!I5")).toEqual({ formula: '=IF(("")="","",(""))' });
    // The start and show dates reach the sheet as date serials inside the formulas.
    expect(written.get("'Daily Tracker'!C3")).toEqual({ formula: '=IF((46272)="","",(46272))' });
    expect(written.get("'Dashboard'!B18")).toEqual({ formula: '=IF((46508)="","TBD",(46508))' });
  });

  it("says the sheet was written but failed its check, records nothing and deletes nothing when the read-back does not match", async () => {
    await linkSheet();
    const { api, calls } = fakeGoogle({ readBack: "wrong" });
    expect(await update(api)).toMatchObject({ ok: false, message: expect.stringMatching(/^The sheet was written but did not pass its read-back check \(\d+ problems: [^;]+; [^;]+; [^;]+\)\. Nothing was recorded\.$/) });
    expect(destructive(calls)).toEqual([]);
    await expectNothingRecorded();
  });

  it("catches a formula that reads back different from the one written, on a tab that gets formulas only", async () => {
    await linkSheet();
    const { api } = fakeGoogle({ after: { "'Logbook'!NH2": { formula: "=1" } } });
    const result = await update(api);
    expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/^The sheet was written but did not pass its read-back check \(1 problem: Logbook!NH2 reads back "=1" but the formula "=.+" was written\)\. Nothing was recorded\.$/) });
    await expectNothingRecorded();
  });

  it("catches a managed cell that is empty after the write", async () => {
    await linkSheet();
    const { api } = fakeGoogle({ after: { "'Dashboard'!I5": undefined } });
    expect(await update(api)).toMatchObject({ ok: false, message: expect.stringMatching(/\(1 problem: Dashboard!I5 reads back (""|undefined) but the formula "=.+" was written\)/) });
    await expectNothingRecorded();
  });

  it("catches a plain value that reads back as a formula, even one that shows the value written", async () => {
    await linkSheet();
    // A first update shows which day-tab cell gets which text.
    const first = fakeGoogle();
    expect(await update(first.api)).toMatchObject({ ok: true });
    const [key, text] = [...first.written].find(([k, v]) => k.startsWith("'High Day'!C") && typeof v === "string" && v !== "") as [string, string];
    const { api } = fakeGoogle({ after: { [key]: { formula: '="x"', value: text } } });
    const result = await update(api);
    expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/\(1 problem: High Day!C\d+ reads back the formula "=\\"x\\"" but the plain value ".+" was written\)/) });
  });

  it("says the sheet changed fully or not at all, and records nothing, when the write itself throws", async () => {
    await linkSheet();
    const { api, calls } = fakeGoogle({ failWrite: true });
    expect(await update(api)).toMatchObject({ ok: false, message: expect.stringMatching(/^The write or its read-back check failed \(POST batchUpdate -> 500\)\. Google applies the write all or not at all, so the sheet either changed fully or not at all; open it to check\. Nothing was recorded\.$/) });
    expect(destructive(calls)).toEqual([]);
    await expectNothingRecorded();
  });

  it("says the same when the read-back's own read throws after the write", async () => {
    await linkSheet();
    // The second metadata read is the read-back's.
    const { api, calls } = fakeGoogle({ failMetaRead: 2 });
    expect(await update(api)).toMatchObject({ ok: false, message: expect.stringMatching(/read-back check failed \(GET meta -> 503\)\. Google applies the write all or not at all.*Nothing was recorded\.$/) });
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
    await expectNothingRecorded();
  });

  it("does not hold an error value the file already showed against it, but fails on a new one", async () => {
    await linkSheet();
    const known = [["ok", "#N/A"]];
    expect(await update(fakeGoogle({ errorsBefore: known, errorsAfter: known }).api)).toMatchObject({ ok: true });
    const fresh = await update(fakeGoogle({ errorsBefore: known, errorsAfter: [["#DIV/0!", "#N/A"]] }).api);
    expect(fresh).toMatchObject({ ok: false, message: expect.stringContaining("Dashboard!R1C1=#DIV/0!") });
  });

  it("fails on a #REF! that the write caused", async () => {
    await linkSheet();
    expect(await update(fakeGoogle({ errorsAfter: [["#REF!"]] }).api)).toMatchObject({ ok: false, message: expect.stringMatching(/written but did not pass its read-back check.*R1C1=#REF!/) });
    await expectNothingRecorded();
  });

  describe("with a programme the app manages on a Saturday", () => {
    const saturday = Array.from({ length: 10 }, (_, i) => rowKey("Training Plan", 80 + i)).concat(Array.from({ length: 11 }, (_, i) => rowKey("Logbook", 70 + i)));
    const showRequests = (calls: Call[]) =>
      calls.filter((c) => c.method === "POST").flatMap((c) => (c.body as { requests: Record<string, unknown>[] }).requests).filter((r) => "updateDimensionProperties" in r);

    /** Gives the client's latest plan a programme that trains on Saturday only, managed by the app or not. */
    async function saturdayProgramme(managed: boolean) {
      const [latest] = await db.select().from(schema.planVersions).where(eq(schema.planVersions.clientId, clientId)).orderBy(desc(schema.planVersions.version)).limit(1);
      const plan = withDefaults(latest.data);
      plan.training = { ...blankTraining(), managed };
      for (const day of WEEKDAYS) plan.rotation[day].training = day === "sat" ? "train" : "rest";
      plan.training.days.sat.exercises[0].name = "Test press";
      await db.update(schema.planVersions).set({ data: plan }).where(eq(schema.planVersions.id, latest.id));
    }

    it("shows the hidden Saturday rows of the Training Plan and the Logbook in the same batch, and checks they are shown", async () => {
      await linkSheet();
      await saturdayProgramme(true);
      const { api, calls, hidden } = fakeGoogle({ hiddenRows: saturday });
      expect(await update(api)).toMatchObject({ ok: true });
      expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
      expect(showRequests(calls)).toHaveLength(2);
      expect(hidden.size).toBe(0);
      expect(calls.filter((c) => c.url.includes("rowMetadata"))).toHaveLength(1);
    });

    it("records nothing when the rows are still hidden after the write", async () => {
      await linkSheet();
      await saturdayProgramme(true);
      const { api } = fakeGoogle({ hiddenRows: saturday, ignoreShownRows: true });
      const result = await update(api);
      expect(result).toMatchObject({ ok: false, message: expect.stringContaining("did not pass its read-back check (2 problems: Training Plan rows 78-89 are still hidden; Logbook rows 69-80 are still hidden)") });
      await expectNothingRecorded();
    });

    it("shows no row and reads no row properties for a programme the app does not manage", async () => {
      await linkSheet();
      await saturdayProgramme(false);
      const { api, calls, hidden } = fakeGoogle({ hiddenRows: saturday });
      expect(await update(api)).toMatchObject({ ok: true });
      expect(showRequests(calls)).toHaveLength(0);
      expect(hidden.size).toBe(21);
      expect(calls.some((c) => c.url.includes("rowMetadata"))).toBe(false);
    });
  });

  describe("with a supplement list the app manages", () => {
    /** Gives the client's latest plan a fictional supplement list, managed by the app. */
    async function managedSupplements() {
      const [latest] = await db.select().from(schema.planVersions).where(eq(schema.planVersions.clientId, clientId)).orderBy(desc(schema.planVersions.version)).limit(1);
      const plan = withDefaults(latest.data);
      plan.supplements = { ...blankSupplements(), managed: true };
      plan.supplements.rows[0] = { name: "Test powder", dosage: "5", timing: "Morning", withFood: "With food", notes: "Test note", link: "https://example.com/test" };
      await db.update(schema.planVersions).set({ data: plan }).where(eq(schema.planVersions.id, latest.id));
    }

    it("writes all 90 cells of a tab that has no managed formula and reads them back, plain values only", async () => {
      await linkSheet();
      await managedSupplements();
      const { api, calls, written } = fakeGoogle({ before: { "'Supplements'!A9": "Old row" } });
      expect(await update(api)).toMatchObject({ ok: true });
      const supplementKeys = [...written.keys()].filter((key) => key.startsWith("'Supplements'!"));
      expect(supplementKeys).toHaveLength(90);
      expect([written.get("'Supplements'!A4"), written.get("'Supplements'!B4"), written.get("'Supplements'!F4"), written.get("'Supplements'!A9")]).toEqual(["Test powder", 5, "https://example.com/test", undefined]);
      // The tab is read back as values only: it was sent no formula, so it is not read as typed.
      const write = calls.findIndex((c) => c.method === "POST");
      expect(asked(calls.slice(write), "UNFORMATTED_VALUE")).toContain("'Supplements'!A4:F18");
      expect(asked(calls.slice(write), "FORMULA").some((r) => r.startsWith("'Supplements'"))).toBe(false);
    });

    it("records nothing when a supplement cell reads back different from what was written", async () => {
      await linkSheet();
      await managedSupplements();
      const { api } = fakeGoogle({ after: { "'Supplements'!C4": "Evening" } });
      expect(await update(api)).toMatchObject({ ok: false, message: expect.stringContaining('Supplements!C4 reads back "Evening" but "Morning" was written') });
      await expectNothingRecorded();
    });
  });

  describe("protection", () => {
    const CLIENT = "client@example.com";
    /**
     * Rules shaped like a hand-built client file: three Daily Tracker rules (the whole tab and two duplicates
     * on C6:D420) and a whole-tab Logbook rule, all with the client as an editor; coach-only rules on the Dashboard,
     * Supplements, Refeed Day and Food Swaps that leave cells open the app writes; and the app's own shape elsewhere.
     */
    const handBuiltRules = (tab: FakeTab): ProtectedRange[] => {
      const id = tab.sheetId * 10;
      const whole = { sheetId: tab.sheetId };
      const open = (...a1: string[]) => a1.map((r) => gridRange(tab.sheetId, r));
      const coach = (...a1: string[]): ProtectedRange[] => [{ protectedRangeId: id + 1, range: whole, warningOnly: false, editors: { users: [OWNER] }, unprotectedRanges: open(...a1) }];
      switch (tab.title) {
        case "Daily Tracker":
          return [
            { protectedRangeId: id + 1, range: whole, editors: { users: [OWNER, CLIENT] }, unprotectedRanges: open("C6:D420") },
            { protectedRangeId: id + 2, range: gridRange(tab.sheetId, "C6:D420"), editors: { users: [OWNER, CLIENT] } },
            { protectedRangeId: id + 3, range: gridRange(tab.sheetId, "C6:D420"), editors: { users: [CLIENT, OWNER] } },
          ];
        case "Logbook":
          return [{ protectedRangeId: id + 1, range: whole, editors: { users: [OWNER, CLIENT] }, unprotectedRanges: open("G5:NG93") }];
        case "Dashboard":
          return coach("C9:C12", "A29:H31");
        case "Supplements":
          return coach("A4:F18");
        case "Refeed Day":
          return coach("C21:D21", "C32:D32");
        case "Food Swaps":
          return coach("B2:I6");
        default:
          return coach();
      }
    };
    const repaired = ["Dashboard", "Daily Tracker", "Logbook", "Supplements", "Refeed Day", "Food Swaps"];

    it("repairs a hand-built client file in the one batch, after the cell writes, and says so; a second update sends no protection", async () => {
      await linkSheet();
      const { api, calls, tabs } = fakeGoogle({ rules: handBuiltRules });
      const result = await update(api);
      expect(result).toMatchObject({ ok: true, message: expect.stringMatching(/^Sheet updated to plan v\d+\. Protection reset on 6 tabs\. No highlights: no plan was saved before the last check-in\.( Note: .*)?$/) });
      expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
      const { requests } = calls.find((c) => c.method === "POST")!.body as { requests: Record<string, unknown>[] };
      // One delete per old rule of each tab that differs, then one add; nothing for the tabs that already match.
      expect(protectionSent(calls)).toEqual(["deleteProtectedRange", "addProtectedRange", ...Array(3).fill("deleteProtectedRange"), "addProtectedRange", ...Array(4).fill(["deleteProtectedRange", "addProtectedRange"]).flat()]);
      const first = requests.findIndex((r) => Object.keys(r)[0].endsWith("ProtectedRange"));
      expect(requests.slice(0, first).every((r) => "updateCells" in r || "updateDimensionProperties" in r)).toBe(true);
      expect(requests.slice(first).every((r) => Object.keys(r)[0].endsWith("ProtectedRange"))).toBe(true);
      // Every tab now has the one rule: the whole tab, the coaching account only, the spec's open ranges.
      expect(protectionProblems(tabs.map((t) => ({ ...t, rules: t.rules! })), OWNER)).toEqual([]);
      for (const tab of tabs.filter((t) => repaired.includes(t.title))) {
        expect(tab.rules![0]).toMatchObject({ range: { sheetId: tab.sheetId }, warningOnly: false, editors: { users: [OWNER], domainUsersCanEdit: false }, unprotectedRanges: CLIENT_PROTECTION[tab.title as ClientTab].map((r) => gridRange(tab.sheetId, r)) });
      }
      // The repaired tabs hold a new rule; the others keep their own.
      expect(tabs.map((t) => t.rules![0].protectedRangeId === t.sheetId * 10 + 1)).toEqual(tabs.map((t) => !repaired.includes(t.title)));
      // The owner is read from Drive with one GET; sharing is never read or touched.
      expect(calls.filter((c) => c.url.includes("fields=owners")).map((c) => c.method)).toEqual(["GET"]);
      expect(calls.some((c) => c.url.includes("/permissions"))).toBe(false);
      expect(destructive(calls)).toEqual([]);
      const [audit] = await audits();
      expect(audit.meta).toMatchObject({ protectionTabs: 6 });

      const again = fakeGoogle({ rules: (tab) => tabs.find((t) => t.title === tab.title)!.rules! });
      const second = await update(again.api);
      expect(second).toMatchObject({ ok: true });
      expect(second.message).not.toMatch(/Protection/);
      expect(protectionSent(again.calls)).toEqual([]);
      expect((await audits()).map((a) => (a.meta as { protectionTabs: number }).protectionTabs).sort()).toEqual([0, 6]);
    });

    it("repairs a tab with no rule or a warning-only rule rather than refusing the file", async () => {
      await linkSheet();
      const { api, calls } = fakeGoogle({ rules: (tab) => (tab.title === "Logbook" ? [] : tab.title === "Dashboard" ? [{ protectedRangeId: 1, range: { sheetId: 0 }, warningOnly: true }] : [appProtectionRule({ sheetId: tab.sheetId, title: tab.title as ClientTab }, OWNER)]) });
      expect(await update(api)).toMatchObject({ ok: true, message: expect.stringMatching(/Protection reset on 2 tabs\./) });
      expect(protectionSent(calls)).toEqual(["deleteProtectedRange", "addProtectedRange", "addProtectedRange"]);
    });

    it.each<[string, (tabs: FakeTab[]) => void, string]>([
      ["a stray editor", (tabs) => tabs[1].rules![0].editors!.users!.push(CLIENT), 'tab "Daily Tracker" lets someone other than the coaching account edit it'],
      ["a missing open range", (tabs) => tabs[5].rules![0].unprotectedRanges!.pop(), 'tab "Logbook" does not leave G85:NG93 open for the client'],
      ["a second rule", (tabs) => tabs[2].rules!.push({ protectedRangeId: 999, range: { sheetId: 2 } }), 'tab "High Day" has 2 protection rules, not one'],
    ])("records nothing when the read-back finds %s", async (_, change, problem) => {
      await linkSheet();
      const { api, calls } = fakeGoogle({ rules: handBuiltRules, afterRules: change });
      const result = await update(api);
      expect(result).toMatchObject({ ok: false, message: expect.stringContaining("did not pass its read-back check") });
      expect(result.message).toContain(problem);
      expect(result.message).not.toContain("@");
      expect(destructive(calls)).toEqual([]);
      await expectNothingRecorded();
    });

    it("refuses before any write when an existing rule has no id, since it cannot be replaced", async () => {
      await linkSheet();
      const { api, calls } = fakeGoogle({ rules: (tab) => (tab.title === "Supplements" ? [{ range: { sheetId: tab.sheetId }, warningOnly: true }] : [appProtectionRule({ sheetId: tab.sheetId, title: tab.title as ClientTab }, OWNER)]) });
      expect(await update(api)).toEqual({ ok: false, message: 'The sheet could not be read, so nothing was written (tab "Supplements" has a protection rule with no id, so it cannot be replaced).' });
      expect(calls.every((c) => c.method === "GET")).toBe(true);
      await expectNothingRecorded();
    });

    it("does not show the owner's address when Google's error about the batch echoes it", async () => {
      await linkSheet();
      const { api } = fakeGoogle({ rules: handBuiltRules, failWrite: true, writeError: "POST batchUpdate -> 400 The editor COACH@example.com is not valid" });
      const result = await update(api);
      expect(result).toMatchObject({ ok: false, message: expect.stringContaining("(POST batchUpdate -> 400 The editor the coaching account is not valid)") });
      expect(result.message.toLowerCase()).not.toContain(OWNER);
      await expectNothingRecorded();
    });

    it("refuses without writing when the coaching account does not own the file", async () => {
      await linkSheet();
      for (const owners of [[{ emailAddress: "someone@example.com", me: false }], [], undefined]) {
        const { api, calls } = fakeGoogle({ owners: owners ?? [{ me: true }] });
        expect(await update(api)).toEqual({ ok: false, message: "The coaching account does not own this sheet, so the app cannot set its protection and nothing was written." });
        expect(calls.every((c) => c.method === "GET")).toBe(true);
      }
      await expectNothingRecorded();
    });

    it("refuses without writing when the sheet is in the Drive trash", async () => {
      await linkSheet();
      const { api, calls } = fakeGoogle({ trashed: true });
      expect(await update(api)).toEqual({ ok: false, message: "This sheet is in the coaching Drive's trash, so nothing was written. Restore it first, then press Update sheet again." });
      expect(calls.every((c) => c.method === "GET")).toBe(true);
      await expectNothingRecorded();
    });
  });

  describe("change highlight", () => {
    // A check-in late on 26 Oct in New York, already 27 Oct in UTC, after every check-in the demo seed has.
    const CHECKIN_AT = new Date("2026-10-27T03:00:00Z");
    const APP_RULE: ConditionalFormatRule = { ranges: [{ sheetId: 2, startRowIndex: 40, endRowIndex: 41, startColumnIndex: 2, endColumnIndex: 5 }], booleanRule: { condition: { type: "CUSTOM_FORMULA", values: [{ userEnteredValue: HIGHLIGHT_MARKER }] }, format: { backgroundColor: { red: 0.9, green: 0.9, blue: 1 } } } };
    const otherRule = (formula: string): ConditionalFormatRule => ({ ranges: [{ sheetId: 2, startRowIndex: 20, endRowIndex: 30, startColumnIndex: 2, endColumnIndex: 5 }], booleanRule: { condition: { type: "CUSTOM_FORMULA", values: [{ userEnteredValue: formula }] }, format: { backgroundColor: { red: 1 } } } });
    /** The update's own audit rows, not the earlier sheet write `baselineSetUp` records. */
    const updateAudits = async () => (await audits()).filter((a) => a.at > CHECKIN_AT);
    const highlightSent = (calls: Call[]) =>
      calls.filter((c) => c.method === "POST").flatMap((c) => (c.body as { requests: Record<string, unknown>[] }).requests).filter((r) => Object.keys(r)[0].endsWith("ConditionalFormatRule"));

    /**
     * Gives the client a check-in at CHECKIN_AT and the latest plan version, v`n`, as the one on the sheet then: from
     * an audit row of a sheet write just before it, or (`fallback`) from that version's own save time. `change`, if
     * given, is saved as v`n+1`, the plan the update writes. `dueDate` makes the check-in an imported one due that day.
     * Returns n.
     */
    async function baselineSetUp(opts: { change?: (plan: Plan) => void; fallback?: boolean; dueDate?: string } = {}): Promise<number> {
      await db.update(schema.clients).set({ timezone: "America/New_York" }).where(eq(schema.clients.id, clientId));
      await db.insert(schema.checkins).values({ clientId, receivedAt: CHECKIN_AT, week: 99, dueDate: opts.dueDate ?? null });
      const [latest] = await db.select().from(schema.planVersions).where(eq(schema.planVersions.clientId, clientId)).orderBy(desc(schema.planVersions.version)).limit(1);
      const before = new Date(CHECKIN_AT.getTime() - 3_600_000);
      if (opts.fallback) await db.update(schema.planVersions).set({ createdAt: before }).where(eq(schema.planVersions.id, latest.id));
      else await db.insert(schema.auditLog).values({ action: "sheet.update", entity: "client", entityId: clientId, at: before, meta: { planVersion: latest.version } });
      if (opts.change) {
        const plan = withDefaults(latest.data);
        opts.change(plan);
        await db.insert(schema.planVersions).values({ clientId, version: latest.version + 1, data: plan });
      }
      return latest.version;
    }

    /** High Day meal 1: a new carb 1 amount and a new carb 2 food (rows 21 and 22); Low Day meal 1: a new fruit (row 27). */
    const threeRows = (plan: Plan) => {
      plan.meals.high[0].carb1 = { food: "Test oats", amount: plan.meals.high[0].carb1.amount + 7 };
      plan.meals.high[0].carb2 = { food: "Test rice", amount: 45 };
      plan.meals.low[0].fruit = { food: "Test berries", amount: 80 };
    };

    it("highlights the changed food rows after the protection, in the same batch, checks them and records them", async () => {
      await linkSheet();
      const base = await baselineSetUp({ change: threeRows });
      const template = otherRule("=$C$3<1");
      const { api, calls, highlights } = fakeGoogle({ rules: () => [], highlights: { "High Day": [template] } });
      const result = await update(api);
      expect(result).toMatchObject({ ok: true, planVersion: base + 1 });
      // The check-in's day in New York, not in UTC.
      expect(result.message).toMatch(/^Sheet updated to plan v\d+\. Protection reset on 9 tabs\. 3 food rows highlighted as changed since the check-in on 26 Oct\.( Note: .*)?$/);
      const { requests } = calls.find((c) => c.method === "POST")!.body as { requests: Record<string, unknown>[] };
      const kinds = requests.map((r) => Object.keys(r)[0]);
      expect(kinds.slice(-2)).toEqual(["addConditionalFormatRule", "addConditionalFormatRule"]);
      expect(kinds.lastIndexOf("addProtectedRange")).toBe(kinds.length - 3);
      const fill = { red: 0xc9 / 255, green: 0xd5 / 255, blue: 0xff / 255 };
      const rule = (sheetId: number, index: number, start: number, end: number) => ({ index, rule: { ranges: [{ sheetId, startRowIndex: start, endRowIndex: end, startColumnIndex: 2, endColumnIndex: 5 }], booleanRule: { condition: { type: "CUSTOM_FORMULA", values: [{ userEnteredValue: HIGHLIGHT_MARKER }] }, format: { backgroundColor: fill } } } });
      // Each rule goes in last, so the template's own rules (here one on High Day) keep priority.
      expect(requests.slice(-2)).toEqual([{ addConditionalFormatRule: rule(2, 1, 20, 22) }, { addConditionalFormatRule: rule(3, 0, 26, 27) }]);
      expect(Object.fromEntries(Object.entries(highlights).map(([tab, rules]) => [tab, rules.length]))).toEqual({ "High Day": 2, "Low Day": 1 });
      expect(highlights["High Day"][0]).toEqual(template);
      const [audit] = await updateAudits();
      expect(audit.meta).toMatchObject({ planVersion: base + 1, highlightBase: base, highlightRows: 3 });
    });

    it("clears the app's old highlights, highest index first, and leaves other rules alone when no food row changed", async () => {
      await linkSheet();
      const base = await baselineSetUp();
      const [a, b] = [otherRule("=A1>0"), otherRule("=B1>0")];
      const { api, calls, highlights } = fakeGoogle({ highlights: { "High Day": [a, APP_RULE, b, APP_RULE], "Refeed Day": [APP_RULE] } });
      const result = await update(api);
      expect(result).toMatchObject({ ok: true, message: expect.stringMatching(/^Sheet updated to plan v\d+\. No food rows changed since the check-in on 26 Oct; highlights cleared\.( Note: .*)?$/) });
      expect(highlightSent(calls)).toEqual([{ deleteConditionalFormatRule: { sheetId: 2, index: 3 } }, { deleteConditionalFormatRule: { sheetId: 2, index: 1 } }, { deleteConditionalFormatRule: { sheetId: 7, index: 0 } }]);
      expect(highlights).toEqual({ "High Day": [a, b], "Refeed Day": [] });
      const [audit] = await updateAudits();
      expect(audit.meta).toMatchObject({ highlightBase: base, highlightRows: 0 });
    });

    it("replaces an old highlight with one on the newly changed rows of the same tab, after the template's rules", async () => {
      await linkSheet();
      await baselineSetUp({ change: threeRows });
      const hide = otherRule("=$C$3<8");
      // The old highlight (rows 41) sits between two template rules.
      const { api, calls, highlights } = fakeGoogle({ highlights: { "High Day": [hide, APP_RULE, otherRule("=Z1")] } });
      expect(await update(api)).toMatchObject({ ok: true, message: expect.stringContaining(" 3 food rows highlighted as changed") });
      const fill = { red: 0xc9 / 255, green: 0xd5 / 255, blue: 0xff / 255 };
      const highRule = { ranges: [{ sheetId: 2, startRowIndex: 20, endRowIndex: 22, startColumnIndex: 2, endColumnIndex: 5 }], booleanRule: { condition: { type: "CUSTOM_FORMULA", values: [{ userEnteredValue: HIGHLIGHT_MARKER }] }, format: { backgroundColor: fill } } };
      expect(highlightSent(calls).slice(0, 2)).toEqual([{ deleteConditionalFormatRule: { sheetId: 2, index: 1 } }, { addConditionalFormatRule: { index: 2, rule: highRule } }]);
      expect(highlights["High Day"]).toEqual([hide, otherRule("=Z1"), highRule]);
    });

    it("names the check-in by its due day, as the app labels it, when its photos came in after midnight", async () => {
      await linkSheet();
      // Due Sunday 25 Oct; its first photo came in at 23:00 on Monday in New York.
      await baselineSetUp({ change: threeRows, dueDate: "2026-10-25" });
      expect(await update(fakeGoogle().api)).toMatchObject({ ok: true, message: expect.stringContaining(" 3 food rows highlighted as changed since the check-in on 25 Oct.") });
    });

    it("records nothing when a rule added in the sheet before the write made a delete take a template rule", async () => {
      await linkSheet();
      await baselineSetUp({ change: threeRows });
      const hide = otherRule("=$C$3<8");
      // Read as [hide, old highlight]; a rule added at the top in the sheet before the batch shifts both, so the delete at 1 takes the hide rule.
      const { api, highlights } = fakeGoogle({ highlights: { "High Day": [hide, APP_RULE] }, beforeHighlights: (rules) => void rules["High Day"].unshift(otherRule("=NEW")) });
      const result = await update(api);
      expect(result).toMatchObject({ ok: false, message: expect.stringContaining("did not pass its read-back check") });
      expect(result.message).toContain(`tab "High Day"'s other conditional formats changed during the update (1 before and after, changed or reordered)`);
      expect(result.message).toContain('tab "High Day" has 2 change highlights, not one');
      expect(highlights["High Day"].some((r) => r.booleanRule?.condition?.values?.[0].userEnteredValue === "=$C$3<8")).toBe(false);
      expect(await updateAudits()).toHaveLength(0);
    });

    it("finds the plan on the sheet from the saved versions when no sheet write was recorded before the check-in", async () => {
      await linkSheet();
      const base = await baselineSetUp({ change: threeRows, fallback: true });
      const result = await update(fakeGoogle().api);
      expect(result).toMatchObject({ ok: true, message: expect.stringContaining(" 3 food rows highlighted as changed since the check-in on 26 Oct.") });
      expect((await updateAudits())[0].meta).toMatchObject({ highlightBase: base, highlightRows: 3 });
    });

    it("clears the highlights and says why when the client has not checked in", async () => {
      await linkSheet();
      await db.delete(schema.checkins).where(eq(schema.checkins.clientId, clientId));
      const { api, calls, highlights } = fakeGoogle({ highlights: { "Low Day": [APP_RULE] } });
      expect(await update(api)).toMatchObject({ ok: true, message: expect.stringMatching(/^Sheet updated to plan v\d+\. No highlights: no check-in yet\.( Note: .*)?$/) });
      expect(highlightSent(calls)).toEqual([{ deleteConditionalFormatRule: { sheetId: 3, index: 0 } }]);
      expect(highlights["Low Day"]).toEqual([]);
      expect((await updateAudits())[0].meta).toMatchObject({ highlightBase: null, highlightRows: 0 });
    });

    it("records nothing when the read-back does not find the highlight as written", async () => {
      await linkSheet();
      await baselineSetUp({ change: threeRows });
      const { api, calls } = fakeGoogle({ afterHighlights: (rules) => void rules["High Day"].pop() });
      const result = await update(api);
      expect(result).toMatchObject({ ok: false, message: expect.stringContaining("did not pass its read-back check") });
      expect(result.message).toContain('tab "High Day" has 0 change highlights, not one');
      // The highlight is checked in the read-back's own metadata read: no read beyond it.
      const write = calls.findIndex((c) => c.method === "POST");
      expect(calls.slice(write).filter(isMetaRead)).toHaveLength(1);
      const row = await clientRow();
      expect([row.sheetPlanVersion, row.sheetWrittenAt]).toEqual([null, null]);
      expect(await updateAudits()).toHaveLength(0);
    });
  });

  it("updates a file the coach has already shared", async () => {
    await linkSheet();
    expect(await update(fakeGoogle({ shared: true }).api)).toMatchObject({ ok: true });
  });

  it("records nothing when the client's sheet changed while the update ran", async () => {
    await linkSheet();
    const { api, calls } = fakeGoogle();
    const racing: GoogleApi = async (method, url, body) => {
      const out = await api(method, url, body);
      if (method === "POST") await linkSheet("other-file");
      return out;
    };
    expect(await update(racing)).toMatchObject({ ok: false, message: expect.stringMatching(/changed while this ran/) });
    expect(destructive(calls)).toEqual([]);
    expect((await clientRow()).sheetFileId).toBe("other-file");
    await expectNothingRecorded();
  });

  it("says the sheet was written but not recorded when recording fails, and leaves the file alone", async () => {
    await linkSheet();
    const { api, calls } = fakeGoogle();
    const failing = Object.create(db, { transaction: { value: async () => { throw new Error("connection lost"); } } }) as typeof db;
    const [pv] = await db.select().from(schema.planVersions).where(eq(schema.planVersions.clientId, clientId)).orderBy(desc(schema.planVersions.version)).limit(1);
    expect(await update(api, clientId, failing)).toEqual({ ok: false, message: `The sheet now shows plan v${pv.version}, but the app could not record that (connection lost). Press Update again.` });
    expect(calls.filter((c) => c.method !== "GET")).toHaveLength(1);
    expect(destructive(calls)).toEqual([]);
    await expectNothingRecorded();
  });

  it("names a failed query by its code only when recording fails, and logs it", async () => {
    await linkSheet();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const failed = Object.assign(new Error('Failed query: insert into "audit_log" ("action") values ($1)\nparams: sheet.update,made-up value'), { cause: { code: "57P01" } });
    const failing = Object.create(db, { transaction: { value: async () => { throw failed; } } }) as typeof db;
    const result = await update(fakeGoogle().api, clientId, failing);
    expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/could not record that \(a database query failed \(57P01\).*Press Update again\.$/) });
    expect(JSON.stringify([result, log.mock.calls])).not.toMatch(/audit_log|made-up value/);
    expect(log.mock.calls).toEqual([["sheet update not recorded", { error: "Error", code: "57P01" }]]);
    log.mockRestore();
    await expectNothingRecorded();
  });

  it("refuses a second update for a client while one is running, and frees the client afterwards", async () => {
    await linkSheet();
    const { api } = fakeGoogle();
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const slow: GoogleApi = async (method, url, body) => {
      await gate;
      return api(method, url, body);
    };
    const first = update(slow);
    expect(await update(api)).toEqual({ ok: false, message: "A sheet write for this client is already running." });
    open();
    expect(await first).toMatchObject({ ok: true });
    expect(await update(api)).toMatchObject({ ok: true });

    const thrown = updateClientSheet(db, async () => { throw new Error("sign-in failed"); }, clientId, DEMO_NOW);
    await expect(thrown).rejects.toThrow("sign-in failed");
    expect(await update(api)).toMatchObject({ ok: true });
  });
});
