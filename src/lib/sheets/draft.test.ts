import { describe, expect, it } from "vitest";
import type { SeasoningSet } from "../foodbank/seasoning";
import { type Food, buildFoodBank } from "../nutrition/calc";
import { emptyPlan } from "../plan/types";
import { quoted } from "./a1";
import { CLIENT_TABS, COACHING_TAB, FOOD_MENU_TAB, planToClientFile } from "./client-file";
import { templateCoachingFormulas } from "./client-formulas";
import { copyFile, createClientDraft, prepareClientTemplate } from "./draft";
import type { GoogleApi } from "./google-api-type";
import { type TabProtection, protectionProblems, protectionRequests } from "./protection";
import { ALLOW_EXTERNAL_IMAGES_REQUEST } from "./restyle-logo";
import { errorCells, verifyDraft } from "./sheet-check";
import { buildCellWrites, buildTemplatePrep, preparedTemplateWrites } from "./sheet-write";
import { trainingRowsToShow } from "./training-cells";
import { type FakeCell, type FakeSheetFile, applyBatchUpdate, copyFakeFile, fakeFileMeta, fakeTabRules, readFakeFile, readRowVisibility, rowKey } from "./test-grid";

/** The config tab of files made by the superseded Plan-tab pipeline; a client file may not have it. */
const PLAN_TAB = "Plan";
const ids = { coaching: 616937603, foodMenu: 1034445048, dayTabs: [11, 12, 13] };
const checkInDay = '=IF(("Monday")="","",("Monday"))';
const writes = { Dashboard: { I5: { formula: checkInDay } }, "High Day": { C21: "Rice", D21: 200, E21: "g" } };
const now = new Date("2026-11-10T09:00:00Z");
/** The account the fakes' token acts as, which owns every file they make. */
const OWNER = "owner@example.com";
/** A fake file's client tabs with their protection, as `protectionProblems` takes them. */
const protectionOf = (file: FakeSheetFile): TabProtection[] => file.tabs.map((t) => ({ sheetId: t.sheetId, title: t.title, rules: fakeTabRules(t) }));
/** The master template's tabs with the sheet ids the fakes give them: the two coach tabs, then the nine client tabs. */
const MASTER_TABS = [COACHING_TAB, FOOD_MENU_TAB, ...CLIENT_TABS];
const masterTabIds: Record<string, number> = Object.fromEntries(MASTER_TABS.map((title, i) => [title, 100 + i]));

const FOOD_LOOKUP = `=IFERROR(INDEX(${quoted(FOOD_MENU_TAB)}!$C:$C,MATCH(C21,${quoted(FOOD_MENU_TAB)}!$A:$A,0)),"")`;

/**
 * A fake of the master template: the two coach tabs and the nine client tabs, every cell of `templateCoachingFormulas()`
 * holding the table's formula, a Food Menu lookup and Food Menu dropdowns on the day tabs, some content on the coach
 * tabs, and a time zone and locale that are not the client file's. Only the Food Menu tab has no protection.
 */
function masterFile(): FakeSheetFile {
  const cells = new Map<string, FakeCell>();
  for (const [tab, formulas] of Object.entries(templateCoachingFormulas())) for (const [address, formula] of Object.entries(formulas)) cells.set(`${quoted(tab)}!${address}`, { formula });
  cells.set("'Coaching'!O10", "Monday");
  cells.set("'Coach - Food Menu'!A6", "Rice");
  cells.set("'High Day'!C21", "Rice");
  cells.set("'High Day'!E21", { formula: FOOD_LOOKUP, value: "g" });
  cells.set("'Supplements'!A1", "SUPPLEMENTS");
  const validation = new Map([
    ["'High Day'!C21", `=${quoted(FOOD_MENU_TAB)}!$A$6:$A$21`],
    ["'Low Day'!P27", `=${quoted(FOOD_MENU_TAB)}!$A$98:$A$105`],
    ["'Refeed Day'!C108", `=${quoted(FOOD_MENU_TAB)}!$A$84:$A$93`],
  ]);
  return { timeZone: "America/New_York", locale: "en_GB", tabs: MASTER_TABS.map((title) => ({ sheetId: masterTabIds[title], title, protection: title === FOOD_MENU_TAB ? "none" : "real" })), cells, validation };
}

type DriveOpts = { master?: FakeSheetFile; failBatch?: boolean; failDelete?: boolean; copyBody?: unknown; afterBatch?: (file: FakeSheetFile) => void; owners?: unknown[]; batchError?: string };
/**
 * A fake Google holding whole files: the master template as "master" and each copy made of a file as "copy1", "copy2"
 * and so on, all owned by `OWNER`. It answers metadata and values reads from a file's state, applies a batchUpdate all or nothing (see
 * `applyBatchUpdate`; `afterBatch` then changes the file, to stand for a write Google applied differently), deletes
 * files, and throws on a call or a file it does not know.
 */
function fakeDrive(opts: DriveOpts = {}) {
  const files = new Map<string, FakeSheetFile>([["master", opts.master ?? masterFile()]]);
  const calls: { method: string; url: string; body?: unknown }[] = [];
  const api: GoogleApi = async (method, url, body) => {
    calls.push({ method, url, body });
    const id = /\/(?:files|spreadsheets)\/([^/:?]+)/.exec(url)?.[1] ?? "";
    const file = files.get(id);
    if (!file) throw new Error(`fake: no file ${id}`);
    if (method === "DELETE") {
      if (opts.failDelete) throw new Error("delete failed");
      files.delete(id);
      return {};
    }
    if (method === "POST" && url.includes("/copy?")) {
      const copy = `copy${files.size}`;
      files.set(copy, copyFakeFile(file));
      return opts.copyBody ?? { id: copy };
    }
    if (method === "POST" && url.endsWith(":batchUpdate")) {
      if (opts.failBatch) throw new Error(opts.batchError ?? "POST batchUpdate -> 500");
      applyBatchUpdate(file, (body as { requests: unknown }).requests);
      opts.afterBatch?.(file);
      return {};
    }
    if (method !== "GET") throw new Error(`fake: unexpected ${method} ${url}`);
    if (url.includes("/permissions")) return { permissions: [{ type: "user", role: "owner", emailAddress: OWNER }] };
    if (url.includes("fields=owners")) return { owners: opts.owners ?? [{ emailAddress: OWNER, me: true }] };
    if (url.includes("values:batchGet")) {
      const query = new URL(url).searchParams;
      return { valueRanges: query.getAll("ranges").map((r) => ({ values: readFakeFile(file, r, query.get("valueRenderOption")) })) };
    }
    if (url.includes("rowMetadata")) return readRowVisibility(url, (tab, row) => file.hiddenRows?.has(rowKey(tab, row)) ?? false);
    return fakeFileMeta(file, url.includes("includeGridData"));
  };
  return { api, calls, files };
}

describe("prepareClientTemplate", () => {
  const opts = { sourceId: "master", folderId: "folder", name: "Prepared" };
  const batches = (calls: { method: string; url: string }[]) => calls.filter((c) => c.method === "POST" && !c.url.includes("/copy?"));
  /** A prepare that must fail: the error, with the checks every failure shares (the copy is deleted last, and the master is untouched). */
  async function refused(drive: ReturnType<typeof fakeDrive>): Promise<Error> {
    const master = copyFakeFile(drive.files.get("master")!);
    const error = await prepareClientTemplate(drive.api, opts, now).catch((e) => e);
    expect(error).toBeInstanceOf(Error);
    expect(drive.calls[drive.calls.length - 1]).toMatchObject({ method: "DELETE" });
    expect(drive.calls[drive.calls.length - 1].url).toContain("/copy1");
    expect([...drive.files.keys()]).toEqual(["master"]);
    expect(drive.files.get("master")).toEqual(master);
    return error;
  }
  const masterWith = (change: (file: FakeSheetFile) => void) => {
    const master = masterFile();
    change(master);
    return master;
  };

  it("copies into the private folder, reads the tabs and every client tab as typed, sends one batch and reads the result back", async () => {
    const { api, calls, files } = fakeDrive();
    expect(await prepareClientTemplate(api, opts, now)).toBe("copy1");
    // The master's "Allow access" first (it has none here, so the copy gets no extra batch), then the copy.
    expect(calls[0]).toMatchObject({ method: "GET" });
    expect(calls[0].url).toContain("/master?fields=properties(importFunctionsExternalUrlAccessAllowed)");
    expect(calls[1]).toMatchObject({ method: "POST", body: { name: "Prepared", parents: ["folder"] } });
    expect(calls[1].url).toContain("/master/copy");

    // Everything before the one batch is a read of the copy: its metadata, then all nine client tabs as typed.
    const batchAt = calls.findIndex((c) => c.url.endsWith("/copy1:batchUpdate"));
    expect(calls.slice(2, batchAt).every((c) => c.method === "GET" && c.url.includes("/copy1"))).toBe(true);
    const readFirst = calls.slice(2, batchAt).filter((c) => c.url.includes("values:batchGet")).flatMap((c) => {
      const query = new URL(c.url).searchParams;
      return query.getAll("ranges").map((r) => `${query.get("valueRenderOption")} ${r}`);
    });
    expect(readFirst).toEqual(CLIENT_TABS.map((tab) => `FORMULA ${quoted(tab)}`));
    expect(batches(calls)).toHaveLength(1);
    // The template prep, then each client tab's hand-made rule replaced with the app's (the coach tabs' go with the tabs).
    const master = masterFile();
    const clientTabs = protectionOf(master).filter((t) => (CLIENT_TABS as readonly string[]).includes(t.title));
    expect(calls[batchAt].body).toEqual({ requests: [...buildTemplatePrep(masterTabIds, now), ...protectionRequests(clientTabs, OWNER)] });
    expect(protectionRequests(clientTabs, OWNER).map((r) => Object.keys(r)[0])).toEqual(Array(9).fill(["deleteProtectedRange", "addProtectedRange"]).flat());
    expect(calls.filter((c) => c.url.includes("fields=owners")).map((c) => c.url.split("?")[0].split("/").pop())).toEqual(["copy1"]);
    expect(calls.some((c) => c.url.includes("values:batchClear") || c.method === "DELETE")).toBe(false);
    expect(calls.slice(batchAt + 1).every((c) => c.method === "GET")).toBe(true);

    // The copy is now a client-shaped file; the master is as it was.
    const prepared = files.get("copy1")!;
    expect(prepared.tabs.map((t) => t.title)).toEqual([...CLIENT_TABS]);
    expect(protectionProblems(protectionOf(prepared), OWNER)).toEqual([]);
    expect([prepared.timeZone, prepared.locale]).toEqual(["Etc/UTC", "en_US"]);
    expect([...prepared.validation]).toEqual([]);
    for (const [tab, cells] of Object.entries(preparedTemplateWrites(now))) for (const [address, formula] of Object.entries(cells)) expect(prepared.cells.get(`${quoted(tab)}!${address}`)).toEqual(formula);
    expect([...prepared.cells.values()].some((cell) => typeof cell === "object" && /coaching/i.test(cell.formula))).toBe(false);
    // What only a draft's values replace still shows a lost reference: the intra K and L cells and the Food Menu lookups.
    expect(prepared.cells.get("'High Day'!K30")).toMatchObject({ value: "#REF!" });
    expect(prepared.cells.get("'High Day'!E21")).toMatchObject({ value: "#REF!" });
    expect(files.get("master")).toEqual(masterFile());
  });

  it.each<[string, (file: FakeSheetFile) => void, RegExp]>([
    ["a formula that reads Coaching and is not in the table", (f) => f.cells.set("'Dashboard'!A30", { formula: "=Coaching!$B$14" }), /\(1 problem: Dashboard!A30 is unknown: .*=Coaching!\$B\$14/],
    ["a table cell that holds a different formula", (f) => f.cells.set("'Daily Tracker'!C3", { formula: "=Coaching!$O$11" }), /\(1 problem: Daily Tracker!C3 is different: .*"=Coaching!\$O\$11" .*"=IF\(Coaching!\$O\$11=/],
    ["a table cell that holds no formula", (f) => f.cells.delete("'Refeed Day'!L41"), /\(1 problem: Refeed Day!L41 is missing: /],
  ])("refuses %s before writing anything, and deletes the copy", async (_name, change, message) => {
    const drive = fakeDrive({ master: masterWith(change) });
    const error = await refused(drive);
    expect(error.message).toMatch(/^the template's formulas that read Coaching do not match the app's formula table, so nothing was written /);
    expect(error.message).toMatch(message);
    expect(batches(drive.calls)).toEqual([]);
  });

  it("gives a count and the first forty when many formulas do not match", async () => {
    const drive = fakeDrive({ master: masterWith((f) => { for (let row = 60; row < 102; row++) f.cells.set(`'Dashboard'!A${row}`, { formula: "=Coaching!$B$14" }); }) });
    const { message } = await refused(drive);
    expect(message).toMatch(/\(42 problems: Dashboard!A60 is unknown/);
    expect(message).toContain("Dashboard!A99 ");
    expect(message).not.toContain("Dashboard!A100");
  });

  it("does not take a text literal or plain text that mentions Coaching for a reader", async () => {
    const master = masterWith((f) => {
      f.cells.set("'Supplements'!B2", { formula: '="Ask on the Coaching call"', value: "Ask on the Coaching call" });
      f.cells.set("'Supplements'!B3", "Coaching!$B$9");
    });
    const { api, files } = fakeDrive({ master });
    expect(await prepareClientTemplate(api, opts, now)).toBe("copy1");
    expect(files.get("copy1")!.cells.get("'Supplements'!B2")).toEqual(master.cells.get("'Supplements'!B2"));
  });

  it.each([[COACHING_TAB], [FOOD_MENU_TAB], ["Logbook"], ["Food Swaps"]])("refuses a template with no %s tab before reading its cells or writing", async (tab) => {
    const drive = fakeDrive({ master: masterWith((f) => { f.tabs = f.tabs.filter((t) => t.title !== tab); }) });
    expect((await refused(drive)).message).toBe(`the template has no "${tab}" tab`);
    expect(drive.calls.some((c) => c.url.includes("values:batchGet"))).toBe(false);
    expect(batches(drive.calls)).toEqual([]);
  });

  it.each<[string, DriveOpts, RegExp]>([
    ["the locale was not applied", { afterBatch: (f) => { f.locale = "en_GB"; } }, /\(1 problem: the file locale is en_GB, not en_US\)/],
    ["the time zone was not applied", { afterBatch: (f) => { f.timeZone = "America/New_York"; } }, /the file time zone is America\/New_York, not Etc\/UTC/],
    ["a coach tab is still there", { afterBatch: (f) => { f.tabs.push({ sheetId: 9, title: PLAN_TAB }); } }, /unexpected tab "Plan"/],
    ["a managed formula reads back different", { afterBatch: (f) => { f.cells.set("'Dashboard'!I5", { formula: '=IF(("Monday")="","",("Monday"))' }); } }, /\(1 problem: Dashboard!I5 reads back .* but the formula "=IF\(\(\\"\\"\)=\\"\\",\\"\\",\(\\"\\"\)\)" was written\)/],
    ["a managed formula was stored as text", { afterBatch: (f) => { f.cells.set("'Logbook'!NH1", (f.cells.get("'Logbook'!NH1") as { formula: string }).formula); } }, /\(1 problem: Logbook!NH1 holds the formula as text, not as a formula\)/],
    ["a managed cell is empty", { afterBatch: (f) => { f.cells.delete("'Training Plan'!N7"); } }, /Training Plan!N7 must hold a formula the app manages but is empty/],
    ["a tab's protection lists another editor", { afterBatch: (f) => { f.tabs.find((t) => t.title === "Logbook")!.rules![0].editors!.users!.push("someone@example.com"); } }, /\(1 problem: tab "Logbook" lets someone other than the coaching account edit it\)/],
    ["a tab's protection is only a warning", { afterBatch: (f) => { f.tabs.find((t) => t.title === "Dashboard")!.rules![0].warningOnly = true; } }, /\(1 problem: tab "Dashboard" is only warning-protected\)/],
    ["a tab's open cells are not the client's", { afterBatch: (f) => { f.tabs.find((t) => t.title === "Daily Tracker")!.rules![0].unprotectedRanges!.push({ sheetId: masterTabIds["Daily Tracker"], startRowIndex: 0, endRowIndex: 1 }); } }, /\(1 problem: tab "Daily Tracker" leaves rows 1:1 open, which the app does not\)/],
    ["a Food Menu dropdown is left outside the cleared cells", { master: masterWith((f) => { f.validation.set("'High Day'!Q21", `=${quoted(FOOD_MENU_TAB)}!$A$98:$A$105`); }) }, /data validation that reads a missing tab, the Food Menu or a lost reference on "High Day" \(1 cell\): Q21/],
  ])("deletes the copy when the read-back fails: %s", async (_name, driveOpts, message) => {
    const drive = fakeDrive(driveOpts);
    const error = await refused(drive);
    expect(error.message).toMatch(/^the prepared template did not pass its read-back check /);
    expect(error.message).toMatch(message);
    expect(batches(drive.calls)).toHaveLength(1);
  });

  it("sets the protection whatever the master's tabs had: none, or a warning only", async () => {
    const master = masterWith((f) => {
      f.tabs.find((t) => t.title === "Logbook")!.protection = "none";
      f.tabs.find((t) => t.title === "Dashboard")!.protection = "warning";
    });
    const { api, files } = fakeDrive({ master });
    expect(await prepareClientTemplate(api, opts, now)).toBe("copy1");
    expect(protectionProblems(protectionOf(files.get("copy1")!), OWNER)).toEqual([]);
  });

  it("does not hold the lost references a draft's values replace against the prepared template", async () => {
    // The master's Food Menu lookup and intra K/L cells show #REF! once the Food Menu is gone; the read-back passes all the same.
    const { api, files } = fakeDrive();
    const id = await prepareClientTemplate(api, opts, now);
    expect([...(await errorCells(api, id))].filter((key) => key.startsWith("High Day!"))).toEqual(["High Day!R21C5=#REF!", ...[30, 41, 52, 63, 74, 85, 96].flatMap((row) => [`High Day!R${row}C11=#REF!`, `High Day!R${row}C12=#REF!`])]);
    expect(files.has(id)).toBe(true);
  });

  it("deletes the copy without writing when the coaching account does not own it", async () => {
    const drive = fakeDrive({ owners: [{ emailAddress: "someone@example.com", me: false }] });
    expect((await refused(drive)).message).toBe("the coaching account does not own the file, so the app cannot set its protection");
    expect(batches(drive.calls)).toEqual([]);
  });

  it("does not let a batch error that echoes the owner's address show it", async () => {
    const drive = fakeDrive({ failBatch: true, batchError: "POST batchUpdate -> 400 invalid editor Owner@Example.com" });
    expect((await refused(drive)).message).toBe("POST batchUpdate -> 400 invalid editor the coaching account");
  });

  it("deletes the copy and rethrows when the batch fails", async () => {
    const drive = fakeDrive({ failBatch: true });
    expect((await refused(drive)).message).toBe("POST batchUpdate -> 500");
  });

  it("names the left-behind copy when the cleanup delete fails too", async () => {
    const { api } = fakeDrive({ failBatch: true, failDelete: true });
    const err = await prepareClientTemplate(api, opts, now).catch((e) => e);
    expect(err).toBeInstanceOf(AggregateError);
    expect(err.message).toMatch(/copy1 could not be deleted/);
    expect(err.errors.map((e: Error) => e.message)).toEqual(["POST batchUpdate -> 500", "delete failed"]);
  });

  it("refuses a copy response without a usable id, without calling DELETE", async () => {
    for (const copyBody of [{}, { id: "" }, { id: "master" }]) {
      const { api, calls } = fakeDrive({ copyBody });
      await expect(prepareClientTemplate(api, opts, now)).rejects.toThrow(/no usable file id/);
      expect(calls.map((c) => c.method)).toEqual(["GET", "POST"]);
    }
  });
});

describe("a draft made from the prepared template", () => {
  const food = (name: string, o: Partial<Food> = {}): Food => ({ name, proteinPer100: 0, carbsPer100: 0, fiberPer100: 0, fatPer100: 0, sodiumMgPer100: 0, potassiumMgPer100: 0, gramsPerUnit: null, unitName: null, ...o });
  const bank = buildFoodBank([food("Rice", { carbsPer100: 28, proteinPer100: 2.5 }), food("Carbs from intraworkout", { carbsPer100: 100 })]);
  const seasoning: SeasoningSet = { tspOptions: [{ label: "0", teaspoons: 0 }, { label: "1/4", teaspoons: 0.25 }] };
  const client = { timezone: "America/New_York", rules: [{ effectiveFrom: "2026-11-02", days: [1], mainWeekday: 1, perDay: 1, photoGapMinutes: 180, deadlineHour: 12 }], startDate: "2026-11-02", showDate: "2027-05-01", contact: { name: "Test Client", email: "test.client@example.com", phone: "555-0100" } };
  const plan = emptyPlan();
  plan.targets.high = { ...plan.targets.high, meals: 3, intraOn: true, intraCarbs: 30 };
  plan.meals.high[0].carb1 = { food: "Rice", amount: 200 };
  const planWrites = planToClientFile(plan, bank, seasoning, client, now);

  it("verifies clean once the plan's values and formulas are written: nine tabs, formulas and numbers read back as written, no lost reference", async () => {
    const { api, files } = fakeDrive();
    const preparedId = await prepareClientTemplate(api, { sourceId: "master", folderId: "folder", name: "Prepared" }, now);
    const draftId = await createClientDraft(api, { preparedId, folderId: "folder", name: "Draft" }, planWrites);
    expect([preparedId, draftId]).toEqual(["copy1", "copy2"]);
    expect(await verifyDraft(api, draftId, planWrites, preparedId)).toEqual([]);
    expect(protectionProblems(protectionOf(files.get(draftId)!), OWNER)).toEqual([]);
    const draft = files.get(draftId)!;
    expect(draft.tabs.map((t) => t.title)).toEqual([...CLIENT_TABS]);
    expect(draft.cells.get("'Dashboard'!I5")).toEqual({ formula: '=IF(("Monday")="","",("Monday"))' });
    expect([draft.cells.get("'High Day'!C21"), draft.cells.get("'High Day'!D21"), draft.cells.get("'High Day'!E21"), draft.cells.get("'High Day'!K30")]).toEqual(["Rice", 200, "g", 0]);
    // The prepared template itself is not changed by the draft.
    expect(files.get(preparedId)!.cells.get("'Dashboard'!I5")).toEqual({ formula: '=IF(("")="","",(""))' });
  });

  it("sends no protection in the draft's batch when the prepared template already has it right", async () => {
    const { api, calls } = fakeDrive();
    const preparedId = await prepareClientTemplate(api, { sourceId: "master", folderId: "folder", name: "Prepared" }, now);
    const draftId = await createClientDraft(api, { preparedId, folderId: "folder", name: "Draft" }, planWrites);
    const [batch] = calls.filter((c) => c.method === "POST" && c.url.endsWith(`/${draftId}:batchUpdate`));
    expect((batch.body as { requests: Record<string, unknown>[] }).requests.some((r) => Object.keys(r)[0].endsWith("ProtectedRange"))).toBe(false);
  });

  it("puts the protection in the draft's one batch when the prepared template predates it, and verifies clean", async () => {
    const { api, calls, files } = fakeDrive();
    const preparedId = await prepareClientTemplate(api, { sourceId: "master", folderId: "folder", name: "Prepared" }, now);
    // A prepared template made before the app set protection: one hand-made rule per tab, with the client as an editor.
    for (const tab of files.get(preparedId)!.tabs) tab.rules = [{ protectedRangeId: 500 + tab.sheetId, range: { sheetId: tab.sheetId }, editors: { users: [OWNER, "client@example.com"] } }];
    const draftId = await createClientDraft(api, { preparedId, folderId: "folder", name: "Draft" }, planWrites);
    const batches = calls.filter((c) => c.method === "POST" && c.url.endsWith(`/${draftId}:batchUpdate`));
    expect(batches).toHaveLength(1);
    const kinds = (batches[0].body as { requests: Record<string, unknown>[] }).requests.map((r) => Object.keys(r)[0]);
    expect(kinds.filter((k) => k.endsWith("ProtectedRange"))).toEqual(Array(9).fill(["deleteProtectedRange", "addProtectedRange"]).flat());
    expect(kinds.findIndex((k) => k.endsWith("ProtectedRange"))).toBe(kinds.length - 18);
    expect(await verifyDraft(api, draftId, planWrites, preparedId)).toEqual([]);
    expect(protectionProblems(protectionOf(files.get(draftId)!), OWNER)).toEqual([]);
  });

  it("does not verify a draft whose protection is wrong after its batch, naming the tab and never an email", async () => {
    const { api, files } = fakeDrive();
    const preparedId = await prepareClientTemplate(api, { sourceId: "master", folderId: "folder", name: "Prepared" }, now);
    const draftId = await createClientDraft(api, { preparedId, folderId: "folder", name: "Draft" }, planWrites);
    const draft = files.get(draftId)!;
    draft.tabs.find((t) => t.title === "Daily Tracker")!.rules![0].editors = { users: [OWNER], groups: ["clients@example.com"], domainUsersCanEdit: true };
    draft.tabs.find((t) => t.title === "Food Swaps")!.rules!.push({ protectedRangeId: 900, range: { sheetId: masterTabIds["Food Swaps"], startRowIndex: 1, endRowIndex: 6 } });
    const problems = await verifyDraft(api, draftId, planWrites, preparedId);
    expect(problems).toEqual(['tab "Daily Tracker" lets a group edit it', 'tab "Daily Tracker" lets everyone in the domain edit it', 'tab "Food Swaps" has 2 protection rules, not one']);
    expect(problems.join(" ")).not.toContain("@");
  });

  describe("with a programme on a weekend block the template hides", () => {
    const weekend = emptyPlan();
    weekend.targets.high = { ...plan.targets.high };
    weekend.meals.high[0].carb1 = { food: "Rice", amount: 200 };
    weekend.training.managed = true;
    weekend.rotation.sat.training = "train";
    weekend.training.days.sat.exercises[0].name = "Test press";
    const writes = planToClientFile(weekend, bank, seasoning, client, now);
    const rows = trainingRowsToShow(weekend);
    /** The master with the rows the real one hides: Saturday's and Sunday's on the Training Plan, Saturday's on the Logbook. */
    const hidingMaster = () => {
      const hidden = [...Array.from({ length: 10 }, (_, i) => [rowKey("Training Plan", 80 + i), rowKey("Training Plan", 93 + i)]).flat(), ...Array.from({ length: 11 }, (_, i) => rowKey("Logbook", 70 + i))];
      return { ...masterFile(), hiddenRows: new Set(hidden) };
    };

    it("shows Saturday's rows in the draft's one batch, leaves Sunday's hidden, and verifies clean", async () => {
      const { api, files, calls } = fakeDrive({ master: hidingMaster() });
      const preparedId = await prepareClientTemplate(api, { sourceId: "master", folderId: "folder", name: "Prepared" }, now);
      const draftId = await createClientDraft(api, { preparedId, folderId: "folder", name: "Draft" }, writes, rows);
      expect(calls.filter((c) => c.method === "POST" && c.url.includes(`/${draftId}:batchUpdate`))).toHaveLength(1);
      expect(await verifyDraft(api, draftId, writes, preparedId, [], rows)).toEqual([]);
      expect([...files.get(draftId)!.hiddenRows!].sort()).toEqual(Array.from({ length: 10 }, (_, i) => rowKey("Training Plan", 93 + i)).sort());
      // The prepared template keeps its hidden rows.
      expect(files.get(preparedId)!.hiddenRows!.size).toBe(31);
    });

    it("does not verify a draft whose rows were not shown, naming the tab and rows only", async () => {
      const { api } = fakeDrive({ master: hidingMaster() });
      const preparedId = await prepareClientTemplate(api, { sourceId: "master", folderId: "folder", name: "Prepared" }, now);
      const draftId = await createClientDraft(api, { preparedId, folderId: "folder", name: "Draft" }, writes);
      expect(await verifyDraft(api, draftId, writes, preparedId, [], rows)).toEqual(["Training Plan rows 78-89 are still hidden", "Logbook rows 69-80 are still hidden"]);
    });
  });

  it("does not verify when only the formulas are written: the Food Menu lookups the values replace still show a lost reference", async () => {
    const { api } = fakeDrive();
    const preparedId = await prepareClientTemplate(api, { sourceId: "master", folderId: "folder", name: "Prepared" }, now);
    const formulasOnly = preparedTemplateWrites(now);
    const draftId = await createClientDraft(api, { preparedId, folderId: "folder", name: "Draft" }, formulasOnly);
    const problems = await verifyDraft(api, draftId, formulasOnly, preparedId);
    expect(problems).toHaveLength(1 + 14 * 3);
    expect(problems[0]).toBe("High Day!R21C5=#REF! shows an error value the prepared template did not (or a lost reference)");
  });
});

/** A fake Google for one copy: records calls and answers a tab list, the sheet ids by position. */
function fake(opts: { tabs?: string[] } = {}) {
  const calls: { method: string; url: string; body?: unknown }[] = [];
  const api: GoogleApi = async (method, url, body) => {
    calls.push({ method, url, body });
    if (url.includes("/copy?")) return { id: "copy1" };
    if (url.includes("fields=owners")) return { owners: [{ emailAddress: OWNER, me: true }] };
    if (method === "GET") {
      const tabs = opts.tabs ?? [COACHING_TAB, FOOD_MENU_TAB, "High Day", "Low Day", "Refeed Day"];
      return { sheets: tabs.map((title, i) => ({ properties: { sheetId: [ids.coaching, ids.foodMenu, ...ids.dayTabs][i] ?? 99, title } })) };
    }
    return {};
  };
  return { api, calls };
}

describe("createClientDraft", () => {
  const opts = { preparedId: "prep", folderId: "folder", name: "Draft" };

  // The copy's tabs, with the ids the fake gives them by position.
  const draftTabs = [PLAN_TAB, "Dashboard", "High Day"];
  const draftTabIds: Record<string, number> = { [PLAN_TAB]: ids.coaching, Dashboard: ids.foodMenu, "High Day": ids.dayTabs[0] };

  it("copies the prepared template, reads its tabs and owner, and writes the cells and protection in one batchUpdate, nothing else", async () => {
    const { api, calls } = fake({ tabs: draftTabs });
    expect(await createClientDraft(api, opts, writes)).toBe("copy1");
    expect(calls.map((c) => c.method + " " + c.url.split("/copy1")[1]?.split("?")[0])).toEqual(["GET undefined", "POST undefined", "GET ", "GET ", "POST :batchUpdate"]);
    expect(calls[0].url).toContain("/prep?fields=properties(importFunctionsExternalUrlAccessAllowed)");
    expect(calls[1].url).toContain("/prep/copy");
    expect(calls[3].url).toContain("drive/v3/files/copy1?supportsAllDrives=true&fields=owners");
    // The fake's tabs have no rules, so each client tab gets the app's; the Plan tab is not a client tab and gets none.
    const unprotected = draftTabs.map((title) => ({ sheetId: draftTabIds[title], title, rules: [] }));
    expect(calls[4].body).toEqual({ requests: [...buildCellWrites(draftTabIds, writes), ...protectionRequests(unprotected, OWNER)] });
    expect(protectionRequests(unprotected, OWNER)).toHaveLength(2);
  });

  it("deletes the copy without writing anything when the copy lacks a written tab", async () => {
    const { api, calls } = fake({ tabs: [PLAN_TAB, "Dashboard"] });
    await expect(createClientDraft(api, opts, writes)).rejects.toThrow('the file has no "High Day" tab');
    expect(calls.map((c) => c.method)).toEqual(["GET", "POST", "GET", "GET", "DELETE"]);
  });

  it("deletes the copy without writing anything when the writes are refused", async () => {
    const { api, calls } = fake();
    await expect(createClientDraft(api, opts, { [COACHING_TAB]: { B5: 1 } })).rejects.toThrow(/coach-only/);
    expect(calls.map((c) => c.method)).toEqual(["GET", "POST", "DELETE"]);
  });
});

describe("copyFile", () => {
  /** A fake Google with one source file, "src", whose "Allow access" is `allowed`; its copy is `copyBody` (default "copy1"). */
  function fakeCopy(allowed: boolean | undefined, copyBody: unknown = { id: "copy1" }, fail: { batch?: boolean; delete?: boolean } = {}) {
    const calls: { method: string; url: string; body?: unknown }[] = [];
    const api: GoogleApi = async (method, url, body) => {
      calls.push({ method, url, body });
      if (method === "GET" && url.includes("/src?fields=properties(importFunctionsExternalUrlAccessAllowed)")) return { properties: allowed === undefined ? {} : { importFunctionsExternalUrlAccessAllowed: allowed } };
      if (method === "POST" && url.includes("/src/copy?")) return copyBody;
      if (method === "POST" && url.endsWith(":batchUpdate")) {
        if (fail.batch) throw new Error("POST batchUpdate -> 500");
        return {};
      }
      if (method === "DELETE" && url.includes("/files/copy1?")) {
        if (fail.delete) throw new Error("delete failed");
        return {};
      }
      throw new Error(`fake: unexpected ${method} ${url}`);
    };
    return { api, calls };
  }

  it("passes the source's \"Allow access\" on to the copy: one batch on the copy, after the copy, that only switches it on", async () => {
    const { api, calls } = fakeCopy(true);
    expect(await copyFile(api, "src", "folder", "Copy")).toBe("copy1");
    expect(calls.map((c) => c.method)).toEqual(["GET", "POST", "POST"]);
    expect(calls[1].url).toContain("/src/copy?");
    expect(calls[2].url).toMatch(/\/spreadsheets\/copy1:batchUpdate$/);
    expect(calls[2].body).toEqual({ requests: [ALLOW_EXTERNAL_IMAGES_REQUEST] });
  });

  it("sends nothing more for a source without it, whether absent or false", async () => {
    for (const allowed of [undefined, false]) {
      const { api, calls } = fakeCopy(allowed);
      expect(await copyFile(api, "src", "folder", "Copy")).toBe("copy1");
      expect(calls.map((c) => c.method)).toEqual(["GET", "POST"]);
    }
  });

  it("deletes the copy and rethrows when switching it on fails, since a throw means no copy was made", async () => {
    const { api, calls } = fakeCopy(true, undefined, { batch: true });
    await expect(copyFile(api, "src", "folder", "Copy")).rejects.toThrow("POST batchUpdate -> 500");
    expect(calls.map((c) => c.method)).toEqual(["GET", "POST", "POST", "DELETE"]);
    expect(calls[3].url).toBe("https://www.googleapis.com/drive/v3/files/copy1?supportsAllDrives=true");
  });

  it("names the left-behind copy when the cleanup delete fails too", async () => {
    const { api } = fakeCopy(true, undefined, { batch: true, delete: true });
    const err = await copyFile(api, "src", "folder", "Copy").catch((e) => e);
    expect(err).toBeInstanceOf(AggregateError);
    expect(err.message).toMatch(/copy1 could not be deleted; delete it by hand/);
    expect(err.errors.map((e: Error) => e.message)).toEqual(["POST batchUpdate -> 500", "delete failed"]);
  });

  it("still refuses a copy response without a usable id, before switching anything on", async () => {
    for (const copyBody of [{}, { id: "" }, { id: "src" }]) {
      const { api, calls } = fakeCopy(true, copyBody);
      await expect(copyFile(api, "src", "folder", "Copy")).rejects.toThrow(/no usable file id/);
      expect(calls.some((c) => c.url.includes(":batchUpdate"))).toBe(false);
    }
  });
});
