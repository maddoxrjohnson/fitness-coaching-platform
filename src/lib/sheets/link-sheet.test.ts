import { asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../../db/migrate-sql";
import * as schema from "../../db/schema";
import { testPg } from "../../db/test-pg";
import type { Db } from "../../db/types";
import { emptyPlan } from "../plan/types";
import type { GoogleApi } from "./google-api-type";
import { GoogleTokenExpired } from "./google-api";
import { isSheetConflict, linkExistingSheet, parseSheetLink } from "./link-sheet";

let pg: ReturnType<typeof testPg>;
let db: ReturnType<typeof drizzle<typeof schema>>;
let clientId: string;

const NOW = new Date("2026-11-01T12:00:00Z");
/** 7 Sept 2026 (a Monday), a date serial. */
const START = 46272;
const FILE = "fakeSheetFileId_000000000000001";
const OTHER_FILE = "fakeSheetFileId_000000000000002";
const LINK = `https://docs.google.com/spreadsheets/d/${FILE}/edit?gid=0#gid=0`;

const addClient = async (name: string, values: { sheetFileId?: string | null; startDate?: string | null } = {}) =>
  (await db.insert(schema.clients).values({ displayName: name, timezone: "America/New_York", ...values }).returning({ id: schema.clients.id }))[0].id;

beforeEach(async () => {
  pg = testPg();
  await applyMigrations((s) => pg.exec(s));
  db = drizzle(pg, { schema });
  clientId = await addClient("Hand Sheet Client");
  return () => pg.close();
});

/** The Daily Tracker as Sheets returns it, one week of dates, with `weights` in the first days' Bodyweight cells. */
function sheet(weights: unknown[], first = START): unknown[][] {
  const rows: unknown[][] = [["Week", "Date", "Bodyweight", "Steps", "", "", "", "Cardio (min)"]];
  for (let d = 0; d < 7; d++) rows.push([d === 0 ? "Week 1" : "", first + d, weights[d] ?? ""]);
  return rows;
}

const OWNED = { mimeType: "application/vnd.google-apps.spreadsheet", trashed: false, owners: [{ me: true }] };

/** A fake Google that answers the Drive metadata GET with `file` and the tracker GET with `values`, recording every call. */
function fake(opts: { file?: unknown; values?: unknown[][] | Error; onDrive?: () => Promise<void> } = {}) {
  const calls: { method: string; url: string }[] = [];
  const api: GoogleApi = async (method, url) => {
    calls.push({ method, url });
    if (url.startsWith("https://www.googleapis.com/drive/v3/files/")) {
      await opts.onDrive?.();
      if (opts.file instanceof Error) throw opts.file;
      return opts.file ?? OWNED;
    }
    if (url.includes("/values:batchGet")) {
      const values = opts.values ?? sheet([180]);
      if (values instanceof Error) throw values;
      return { valueRanges: [{ values }] };
    }
    throw new Error(`unexpected call ${method} ${url}`);
  };
  let connected = 0;
  const connect = async () => {
    connected++;
    return api;
  };
  return { api, calls, connect, connected: () => connected };
}

const clientRow = async (id = clientId) => (await db.select().from(schema.clients).where(eq(schema.clients.id, id)))[0];
const stored = () => db.select().from(schema.trackerDays).where(eq(schema.trackerDays.clientId, clientId)).orderBy(asc(schema.trackerDays.date));
const audits = () => db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "sheet.link"));
const link = (g: ReturnType<typeof fake>, input: unknown = LINK, id = clientId, reserved: string[] = [], on: Db = db) => linkExistingSheet(on, g.connect, id, input, NOW, reserved);

/** Asserts the refusal changed nothing: no sheet, no rows, no read time, no start date, no audit row. */
async function unchanged() {
  expect(await clientRow()).toMatchObject({ sheetFileId: null, trackerReadAt: null, startDate: null });
  expect(await stored()).toHaveLength(0);
  expect(await audits()).toHaveLength(0);
}

describe("parseSheetLink", () => {
  it("takes the id from a sheet link, whatever follows it", () => {
    expect(parseSheetLink(LINK)).toBe(FILE);
    expect(parseSheetLink(`https://docs.google.com/spreadsheets/d/${FILE}`)).toBe(FILE);
    expect(parseSheetLink(`https://docs.google.com/spreadsheets/d/${FILE}/`)).toBe(FILE);
    expect(parseSheetLink(`  https://docs.google.com/spreadsheets/d/${FILE}/edit?usp=sharing  `)).toBe(FILE);
    expect(parseSheetLink(`https://docs.google.com/spreadsheets/d/${FILE}#gid=12`)).toBe(FILE);
  });

  it("takes the id from a link with a signed-in account or a Workspace domain", () => {
    expect(parseSheetLink(`https://docs.google.com/spreadsheets/u/1/d/${FILE}/edit`)).toBe(FILE);
    expect(parseSheetLink(`https://docs.google.com/spreadsheets/u/0/d/${FILE}`)).toBe(FILE);
    expect(parseSheetLink(`https://docs.google.com/a/example.com/spreadsheets/d/${FILE}/edit#gid=0`)).toBe(FILE);
    expect(parseSheetLink(`https://docs.google.com/a/example.com/spreadsheets/u/2/d/${FILE}/edit`)).toBe(FILE);
  });

  it("takes a bare id", () => {
    expect(parseSheetLink(FILE)).toBe(FILE);
    expect(parseSheetLink(` ${FILE}\n`)).toBe(FILE);
  });

  it("refuses other hosts, Drive folders, other Google files and junk", () => {
    for (const bad of [
      `https://evil.example.com/spreadsheets/d/${FILE}/edit`,
      `https://docs.google.com.example.com/spreadsheets/d/${FILE}/edit`,
      `http://docs.google.com/spreadsheets/d/${FILE}/edit`,
      `https://drive.google.com/drive/folders/${FILE}`,
      `https://docs.google.com/document/d/${FILE}/edit`,
      `https://docs.google.com/spreadsheets/d/short/edit`,
      `https://docs.google.com/spreadsheets/u/x/d/${FILE}/edit`,
      `https://docs.google.com/a/spreadsheets/d/${FILE}/edit`,
      "https://docs.google.com/spreadsheets/d/e/2PACX-published/pubhtml",
      "short-id",
      `${FILE} extra`,
      "",
      "   ",
      null,
      42,
    ])
      expect(parseSheetLink(bad)).toBeNull();
  });
});

describe("linkExistingSheet", () => {
  it("links the sheet, saves the tracker and audits counts only", async () => {
    const g = fake({ values: sheet([180, 181, "n/a"]) });
    const result = await link(g);
    expect(result).toMatchObject({ ok: true, message: expect.stringContaining("Sheet linked. The tracker has 7 dated days.") });
    expect(result.message).toContain("Update sheet will refuse it");
    const c = await clientRow();
    expect(c).toMatchObject({ sheetFileId: FILE, sheetPlanVersion: null, sheetWrittenAt: null, trackerReadAt: NOW, trackerIgnoredCells: 1, updatedAt: NOW });
    const rows = await stored();
    expect(rows).toHaveLength(7);
    expect(rows[0]).toMatchObject({ date: "2026-09-07", week: 1, weightLb: 180 });
    const [audit] = await audits();
    expect(audit).toMatchObject({ entity: "client", entityId: clientId, meta: { days: 7, startDateSet: true } });
    expect(JSON.stringify(audit.meta)).not.toContain(FILE);
  });

  it("only ever sends GETs: the Drive metadata, then the tracker", async () => {
    const g = fake();
    await link(g);
    expect(g.calls.map((c) => c.method)).toEqual(["GET", "GET"]);
    const drive = new URL(g.calls[0].url);
    expect(drive.pathname).toBe(`/drive/v3/files/${FILE}`);
    expect(drive.searchParams.get("supportsAllDrives")).toBe("true");
    expect(drive.searchParams.get("fields")).toBe("mimeType,trashed,owners(me)");
    const tracker = new URL(g.calls[1].url);
    expect(tracker.pathname).toContain(`${FILE}/values:batchGet`);
    expect(tracker.searchParams.get("ranges")).toBe("'Daily Tracker'!A5:J421");
  });

  it("sets an empty start date from the sheet's first day", async () => {
    const result = await link(fake());
    expect(result.message).toContain("Start date set to Mon, Sep 7, 2026 from the sheet.");
    expect((await clientRow()).startDate).toBe("2026-09-07");
  });

  it("leaves a set start date alone and says when it differs from the sheet", async () => {
    const id = await addClient("Dated Client", { startDate: "2026-09-14" });
    const result = await link(fake(), LINK, id);
    expect(result.ok).toBe(true);
    expect(result.message).toContain("Mon, Sep 14, 2026");
    expect(result.message).toContain("Mon, Sep 7, 2026");
    expect(result.message).toContain("differs");
    expect(result.message).not.toContain("Start date set");
    expect((await clientRow(id)).startDate).toBe("2026-09-14");
    expect((await audits())[0].meta).toEqual({ days: 7, startDateSet: false });
  });

  it("takes the earliest date in the tracker, not the first row's", async () => {
    const shuffled = sheet([]);
    shuffled[1][1] = START + 6;
    shuffled[7][1] = START;
    const result = await link(fake({ values: shuffled }));
    expect(result.message).toContain("Start date set to Mon, Sep 7, 2026 from the sheet.");
    expect((await clientRow()).startDate).toBe("2026-09-07");
  });

  it("links but leaves the start date empty when the sheet's date is too far back or ahead", async () => {
    // 800 days before 7 Sept 2026 is 29 Jun 2024, more than 2 years before NOW; 450 days after is 1 Dec 2027.
    for (const [first, shown] of [
      [START - 800, "Sat, Jun 29, 2024"],
      [START + 450, "Wed, Dec 1, 2027"],
    ] as const) {
      const id = await addClient(`Odd Dates ${first}`);
      const result = await link(fake({ values: sheet([180], first) }), LINK.replace(FILE, `${FILE}${first}`), id);
      expect(result).toMatchObject({ ok: true, message: expect.stringContaining(`${shown}, looks wrong`) });
      expect(result.message).toContain("left empty");
      expect(result.message).not.toContain("Start date set");
      expect(await clientRow(id)).toMatchObject({ sheetFileId: `${FILE}${first}`, startDate: null });
      expect((await audits()).at(-1)?.meta).toEqual({ days: 7, startDateSet: false });
    }
  });

  it("takes a date at the edges of the window", async () => {
    // NOW is 1 Nov 2026: 1 Nov 2024 and 1 Nov 2027 are both believable.
    const edges = [START - 675, START + 420];
    for (const first of edges) {
      const id = await addClient(`Edge ${first}`);
      const result = await link(fake({ values: sheet([180], first) }), `${FILE}${first}`, id);
      expect(result.message).toContain("Start date set to");
    }
  });

  it("does not compare a set start date with an unbelievable sheet date", async () => {
    const id = await addClient("Dated Odd", { startDate: "2026-09-14" });
    const result = await link(fake({ values: sheet([180], START - 800) }), LINK, id);
    expect(result.message).toContain("not compared with it");
    expect(result.message).not.toContain("differs");
    expect((await clientRow(id)).startDate).toBe("2026-09-14");
  });

  it("says nothing about the start date when it matches the sheet", async () => {
    const id = await addClient("Same Start", { startDate: "2026-09-07" });
    const result = await link(fake(), LINK, id);
    expect(result.message).not.toContain("differs");
    expect(result.message).not.toContain("Start date set");
  });

  it("refuses before signing in when the client is missing, already has a sheet, or the link is bad", async () => {
    const g = fake();
    expect(await link(g, LINK, "not-a-uuid")).toEqual({ ok: false, message: "That client no longer exists." });
    expect(await link(g, LINK, "00000000-0000-4000-8000-000000000000")).toEqual({ ok: false, message: "That client no longer exists." });
    const has = await addClient("Has Sheet", { sheetFileId: OTHER_FILE });
    expect(await link(g, LINK, has)).toEqual({ ok: false, message: "This client already has a sheet." });
    expect(await link(g, "https://drive.google.com/drive/folders/abc")).toEqual({ ok: false, message: "Paste the sheet's link from the address bar, or its file id." });
    expect(g.connected()).toBe(0);
    expect(g.calls).toHaveLength(0);
    await unchanged();
  });

  it("refuses before signing in when the latest plan has training managed by the app, and links once it is off", async () => {
    const managed = emptyPlan();
    managed.training.managed = true;
    // A plan from before training existed has no training key: not managed.
    const old: Partial<ReturnType<typeof emptyPlan>> = emptyPlan();
    delete old.training;
    await db.insert(schema.planVersions).values([{ clientId, version: 1, data: old as never }, { clientId, version: 2, data: managed }]);
    const g = fake();
    expect(await link(g)).toEqual({
      ok: false,
      message:
        "This client's plan has its training programme managed by the app, so the next Update sheet would replace the training programme on this sheet. Turn that switch off in the plan editor's Training section and save, then link the sheet.",
    });
    expect(g.connected()).toBe(0);
    await unchanged();

    await db.insert(schema.planVersions).values({ clientId, version: 3, data: emptyPlan() });
    expect(await link(g)).toMatchObject({ ok: true });
  });

  it("refuses when a managed plan is saved while Google is read", async () => {
    const managed = emptyPlan();
    managed.training.managed = true;
    const g = fake({ onDrive: async () => void (await db.insert(schema.planVersions).values({ clientId, version: 1, data: managed })) });
    expect(await link(g)).toEqual({ ok: false, message: expect.stringContaining("Turn that switch off") });
    await unchanged();
  });

  it("refuses before signing in when the latest plan has supplements managed by the app, naming the section, and links once it is off", async () => {
    const managed = emptyPlan();
    managed.supplements.managed = true;
    // A plan from before supplements existed has no supplements key: not managed.
    const old: Partial<ReturnType<typeof emptyPlan>> = emptyPlan();
    delete old.supplements;
    await db.insert(schema.planVersions).values([{ clientId, version: 1, data: old as never }, { clientId, version: 2, data: managed }]);
    const g = fake();
    expect(await link(g)).toEqual({
      ok: false,
      message:
        "This client's plan has its supplement list managed by the app, so the next Update sheet would replace the supplement list on this sheet. Turn that switch off in the plan editor's Supplements section and save, then link the sheet.",
    });
    expect(g.connected()).toBe(0);
    await unchanged();

    await db.insert(schema.planVersions).values({ clientId, version: 3, data: emptyPlan() });
    expect(await link(g)).toMatchObject({ ok: true });
  });

  it("names both sections when the plan manages training and supplements, also when saved while Google is read", async () => {
    const both = emptyPlan();
    both.training.managed = true;
    both.supplements.managed = true;
    const message =
      "This client's plan has its training programme and supplement list managed by the app, so the next Update sheet would replace them on this sheet. Turn those switches off in the plan editor's Training and Supplements sections and save, then link the sheet.";
    const g = fake({ onDrive: async () => void (await db.insert(schema.planVersions).values({ clientId, version: 1, data: both })) });
    expect(await link(g)).toEqual({ ok: false, message });
    await unchanged();
    expect(await link(fake())).toEqual({ ok: false, message });
  });

  it("refuses before signing in when the latest plan has day notes managed by the app, naming the section, and links once it is off", async () => {
    const managed = emptyPlan();
    managed.dayNotes.managed = true;
    // A plan from before day notes existed has no dayNotes key: not managed.
    const old: Partial<ReturnType<typeof emptyPlan>> = emptyPlan();
    delete old.dayNotes;
    await db.insert(schema.planVersions).values([{ clientId, version: 1, data: old as never }, { clientId, version: 2, data: managed }]);
    const g = fake();
    expect(await link(g)).toEqual({
      ok: false,
      message:
        "This client's plan has its day-tab notes and water managed by the app, so the next Update sheet would replace the day-tab notes and water on this sheet. Turn that switch off in the plan editor's Day notes and water section and save, then link the sheet.",
    });
    expect(g.connected()).toBe(0);
    await unchanged();

    await db.insert(schema.planVersions).values({ clientId, version: 3, data: emptyPlan() });
    expect(await link(g)).toMatchObject({ ok: true });
  });

  it("names all three sections when the plan manages training, supplements and day notes", async () => {
    const all = emptyPlan();
    all.training.managed = true;
    all.supplements.managed = true;
    all.dayNotes.managed = true;
    await db.insert(schema.planVersions).values({ clientId, version: 1, data: all });
    const g = fake();
    expect(await link(g)).toEqual({
      ok: false,
      message:
        "This client's plan has its training programme, supplement list and day-tab notes and water managed by the app, so the next Update sheet would replace them on this sheet. Turn those switches off in the plan editor's Training, Supplements and Day notes and water sections and save, then link the sheet.",
    });
    expect(g.connected()).toBe(0);
    await unchanged();
  });

  it("refuses before signing in when the latest plan has Dashboard details managed by the app, naming the section, and links once it is off", async () => {
    const managed = emptyPlan();
    managed.dashboard.managed = true;
    // A plan from before Dashboard details existed has no dashboard key: not managed.
    const old: Partial<ReturnType<typeof emptyPlan>> = emptyPlan();
    delete old.dashboard;
    await db.insert(schema.planVersions).values([{ clientId, version: 1, data: old as never }, { clientId, version: 2, data: managed }]);
    const g = fake();
    expect(await link(g)).toEqual({
      ok: false,
      message:
        "This client's plan has its Dashboard details managed by the app, so the next Update sheet would replace the Dashboard details on this sheet. Turn that switch off in the plan editor's Dashboard details section and save, then link the sheet.",
    });
    expect(g.connected()).toBe(0);
    await unchanged();

    await db.insert(schema.planVersions).values({ clientId, version: 3, data: emptyPlan() });
    expect(await link(g)).toMatchObject({ ok: true });
  });

  it("refuses before signing in when the latest plan has standard texts managed by the app, naming the section, and links once it is off", async () => {
    const managed = emptyPlan();
    managed.standardTexts.managed = true;
    // An older version from before standard texts existed (no standardTexts key) sits under it; only the latest is read.
    const old: Partial<ReturnType<typeof emptyPlan>> = emptyPlan();
    delete old.standardTexts;
    await db.insert(schema.planVersions).values([{ clientId, version: 1, data: old as never }, { clientId, version: 2, data: managed }]);
    const g = fake();
    expect(await link(g)).toEqual({
      ok: false,
      message:
        "This client's plan has its standard texts managed by the app, so the next Update sheet would replace the standard texts on this sheet. Turn that switch off in the plan editor's Standard texts section and save, then link the sheet.",
    });
    expect(g.connected()).toBe(0);
    await unchanged();

    await db.insert(schema.planVersions).values({ clientId, version: 3, data: emptyPlan() });
    expect(await link(g)).toMatchObject({ ok: true });
  });

  it("names every section when the plan manages all five parts", async () => {
    const all = emptyPlan();
    all.training.managed = true;
    all.supplements.managed = true;
    all.dayNotes.managed = true;
    all.dashboard.managed = true;
    all.standardTexts.managed = true;
    await db.insert(schema.planVersions).values({ clientId, version: 1, data: all });
    const g = fake();
    expect(await link(g)).toEqual({
      ok: false,
      message:
        "This client's plan has its training programme, supplement list, day-tab notes and water, Dashboard details and standard texts managed by the app, so the next Update sheet would replace them on this sheet. Turn those switches off in the plan editor's Training, Supplements, Day notes and water, Dashboard details and Standard texts sections and save, then link the sheet.",
    });
    expect(g.connected()).toBe(0);
    await unchanged();
  });

  it("refuses the app's own template files before signing in", async () => {
    const g = fake();
    expect(await link(g, LINK, clientId, [OTHER_FILE, FILE])).toEqual({ ok: false, message: "That is the app's own template, not a client sheet." });
    expect(await link(g, FILE, clientId, [FILE])).toMatchObject({ ok: false, message: expect.stringContaining("app's own template") });
    expect(g.connected()).toBe(0);
    await unchanged();
  });

  it("refuses when this client gets a sheet while Google is read", async () => {
    const g = fake({ onDrive: async () => void (await db.update(schema.clients).set({ sheetFileId: OTHER_FILE }).where(eq(schema.clients.id, clientId))) });
    expect(await link(g)).toEqual({ ok: false, message: "This client already has a sheet." });
    expect(await clientRow()).toMatchObject({ sheetFileId: OTHER_FILE, startDate: null, trackerReadAt: null });
    expect(await stored()).toHaveLength(0);
    expect(await audits()).toHaveLength(0);
  });

  it("turns the sheet index's violation into the another-client refusal", async () => {
    // What the driver throws when a second link of the file commits first, wrapped as drizzle wraps it.
    const failing = new Proxy(db, {
      get: (target, key, receiver) =>
        key === "transaction"
          ? async () => {
              throw Object.assign(new Error(`Failed query params: ${FILE}`), { cause: { code: "23505", constraint_name: "clients_sheet_file_id_uq" } });
            }
          : Reflect.get(target, key, receiver),
    }) as unknown as Db;
    expect(await link(fake(), LINK, clientId, [], failing)).toEqual({ ok: false, message: "That sheet is already linked to another client." });
    const other = Object.assign(new Error(`Failed query params: ${FILE}`), { cause: { code: "40001" } });
    const broken = new Proxy(db, { get: (t, k, r) => (k === "transaction" ? async () => { throw other; } : Reflect.get(t, k, r)) }) as unknown as Db;
    const result = await link(fake(), LINK, clientId, [], broken);
    expect(result).toEqual({ ok: false, message: "The sheet could not be linked. Try again." });
    await unchanged();
  });

  it("refuses before signing in when another client has that sheet", async () => {
    const g = fake();
    await addClient("Other Client", { sheetFileId: FILE });
    expect(await link(g)).toEqual({ ok: false, message: "That sheet is already linked to another client." });
    expect(g.connected()).toBe(0);
    await unchanged();
  });

  it("refuses when another client takes the sheet while Google is read", async () => {
    const g = fake({ onDrive: async () => void (await addClient("Racing Client", { sheetFileId: FILE })) });
    expect(await link(g)).toEqual({ ok: false, message: "That sheet is already linked to another client." });
    await unchanged();
  });

  it("refuses a sheet the coaching account does not own", async () => {
    for (const owners of [[{ me: false }], [], undefined]) {
      const result = await link(fake({ file: { ...OWNED, owners } }));
      expect(result).toMatchObject({ ok: false, message: expect.stringContaining("not owned by the coaching account") });
    }
    await unchanged();
  });

  it("refuses an uploaded Excel file and other files that are not Google Sheets", async () => {
    const xlsx = await link(fake({ file: { ...OWNED, mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" } }));
    expect(xlsx).toMatchObject({ ok: false, message: expect.stringContaining("Save as Google Sheets") });
    const doc = await link(fake({ file: { ...OWNED, mimeType: "application/vnd.google-apps.document" } }));
    expect(doc).toMatchObject({ ok: false, message: expect.stringContaining("not a Google Sheet") });
    await unchanged();
  });

  it("refuses a trashed sheet", async () => {
    expect(await link(fake({ file: { ...OWNED, trashed: true } }))).toMatchObject({ ok: false, message: expect.stringContaining("trash") });
    await unchanged();
  });

  it("refuses when Drive will not open the file, and redacts the reason", async () => {
    const g = fake({ file: new Error(`GET /drive/v3/files/${FILE} -> 404 File not found: ${FILE}`) });
    const result = await link(g);
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining("cannot open that file") });
    expect(result.message).toContain("404");
    expect(result.message).not.toContain(FILE);
    expect(g.calls).toHaveLength(1);
    await unchanged();
  });

  it("refuses when the tracker cannot be read, and redacts the reason", async () => {
    const result = await link(fake({ values: new Error(`GET ${FILE} -> 503`) }));
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining("could not be read") });
    expect(result.message).not.toContain(FILE);
    await unchanged();
  });

  it("lets an expired sign-in through as itself", async () => {
    await expect(link(fake({ file: new GoogleTokenExpired() }))).rejects.toBeInstanceOf(GoogleTokenExpired);
    await expect(link(fake({ values: new GoogleTokenExpired() }))).rejects.toBeInstanceOf(GoogleTokenExpired);
    await unchanged();
  });

  it("refuses a tracker that is not laid out as the app expects", async () => {
    const moved = sheet([180]);
    moved[0][2] = "Weight";
    expect(await link(fake({ values: moved }))).toMatchObject({ ok: false, message: expect.stringContaining("not laid out") });
    await unchanged();
  });

  it("refuses a tracker with no dates", async () => {
    const blank = sheet([]).map((r, i) => (i === 0 ? r : [r[0], ""]));
    expect(await link(fake({ values: blank }))).toMatchObject({ ok: false, message: expect.stringContaining("start date is not set") });
    await unchanged();
  });

  it("keeps the link when the rows cannot be saved, and says to refresh", async () => {
    await pg.exec(`ALTER TABLE "tracker_days" ADD CONSTRAINT "test_refuse_rows" CHECK (false)`);
    const result = await link(fake());
    expect(result).toMatchObject({ ok: true, message: expect.stringContaining("press Refresh tracker") });
    expect(await clientRow()).toMatchObject({ sheetFileId: FILE, trackerReadAt: null, startDate: "2026-09-07" });
    expect(await stored()).toHaveLength(0);
    expect(await audits()).toHaveLength(1);
  });

  it("stops a second client linking the same file at the index", async () => {
    await addClient("Other Client", { sheetFileId: FILE });
    await expect(db.insert(schema.clients).values({ displayName: "Third", timezone: "UTC", sheetFileId: FILE })).rejects.toSatisfy(isSheetConflict);
    // Many clients may still have no sheet.
    await addClient("No Sheet A");
    await addClient("No Sheet B");
  });
});

describe("isSheetConflict", () => {
  it("knows the sheet index's violation, wrapped or not, and nothing else", () => {
    expect(isSheetConflict({ code: "23505", constraint_name: "clients_sheet_file_id_uq" })).toBe(true);
    expect(isSheetConflict({ message: "Failed query", cause: { code: "23505", constraint: "clients_sheet_file_id_uq" } })).toBe(true);
    expect(isSheetConflict({ code: "23505", constraint_name: "clients_whatsapp_name_lower_uq" })).toBe(false);
    expect(isSheetConflict(new Error("boom"))).toBe(false);
  });
});
