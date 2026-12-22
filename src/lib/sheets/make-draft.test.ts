import { desc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyMigrations } from "../../db/migrate-sql";
import { seedDemo } from "../../db/seed-demo";
import * as schema from "../../db/schema";
import { DEMO_NOW } from "../demo";
import { planToClientFile } from "./client-file";
import type { GoogleApi } from "./google-api-type";
import { makeDraftForClient } from "./make-draft";
import { protectionProblems } from "./protection";
import { type FakeTab, applyCellWrites, applyProtectionRequest, asReadBack, fakeTabRules, readGrid, readRowVisibility, renderCell } from "./test-grid";
import { testPg } from "../../db/test-pg";

// The real module, with `planToClientFile` wrapped so one test can hand the draft writes that leave a managed formula out.
vi.mock("./client-file", async (importOriginal) => {
  const real = await importOriginal<typeof import("./client-file")>();
  return { ...real, planToClientFile: vi.fn(real.planToClientFile) };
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
  // A client of its own, so the no-plan case is always tested whatever the demo seed holds.
  [{ id: noPlanId }] = await db.insert(schema.clients).values({ displayName: "No Plan", timezone: "America/New_York" }).returning({ id: schema.clients.id });
  return () => pg.close();
});

const google = { preparedId: "prepared-template", allowedEmails: [] as string[] };
const OWNER = "coach@example.com";
const TABS = ["Dashboard", "Daily Tracker", "High Day", "Low Day", "Training Plan", "Logbook", "Supplements", "Refeed Day", "Food Swaps"];

/**
 * A fake Google whose copies have the nine client tabs (or `tabs`, for a prepared template of another shape) and read
 * back what was written (a formula as its text for FORMULA and as a computed stand-in otherwise), unless `readBack`
 * says otherwise. Each copy's tabs start with one hand-made rule (see `fakeTabRules`), as a prepared template made
 * before the app set protection has; the batch's protection requests change them, and `afterRules` then changes them
 * again. The coaching account, `OWNER`, owns the copy.
 */
function fakeGoogle(opts: { readBack?: "ok" | "wrong"; failDelete?: boolean; failReadBack?: boolean; tabs?: string[]; afterRules?: (tabs: FakeTab[]) => void } = {}) {
  const tabs = opts.tabs ?? TABS;
  const protection: FakeTab[] = tabs.map((title, i) => ({ sheetId: i, title }));
  const calls: { method: string; url: string; body?: unknown }[] = [];
  const written = new Map<string, unknown>();
  const api: GoogleApi = async (method, url, body) => {
    calls.push({ method, url, body });
    if (method === "DELETE") {
      if (opts.failDelete) throw new Error("delete failed");
      return {};
    }
    if (url.includes("/copy?")) return { id: "draft1" };
    if (method === "POST" && url.endsWith(":batchUpdate")) {
      const cells = (body as { requests: Record<string, unknown>[] }).requests.filter((r) => !applyProtectionRequest(protection, r));
      opts.afterRules?.(protection);
      applyCellWrites(cells, (sheetId) => tabs[sheetId], (key, value) => written.set(key, value));
      return {};
    }
    if (url.includes("fields=parents")) return { parents: ["folder1"] };
    if (url.includes("fields=owners")) return { owners: [{ emailAddress: OWNER, me: true }] };
    if (url.includes("/permissions")) return { permissions: [{ type: "user", role: "owner", emailAddress: OWNER }] };
    if (url.includes("values:batchGet")) {
      if (opts.failReadBack) throw new Error("GET values -> 503");
      const query = new URL(url).searchParams;
      const render = query.get("valueRenderOption");
      return { valueRanges: query.getAll("ranges").map((r) => ({ values: readGrid(r, (k) => (written.has(k) ? (opts.readBack === "wrong" ? "stale" : renderCell(written.get(k), render)) : undefined)) })) };
    }
    // No row of a copy is hidden here; the hidden weekend rows are tested with the draft itself.
    if (url.includes("rowMetadata")) return readRowVisibility(url, () => false);
    if (method === "GET") {
      return { properties: { timeZone: "Etc/UTC", locale: "en_US" }, sheets: protection.map((tab) => ({ properties: { sheetId: tab.sheetId, title: tab.title }, protectedRanges: fakeTabRules(tab).map(asReadBack) })) };
    }
    return {};
  };
  return { api, calls, protection };
}

describe("makeDraftForClient", () => {
  it("makes the draft in the prepared template's folder, records its id and audits, and shares nothing", async () => {
    const { api, calls, protection } = fakeGoogle();
    await db.update(schema.clients).set({ startDate: "2026-09-07", showDate: "2027-05-01" }).where(eq(schema.clients.id, clientId));
    const result = await makeDraftForClient(db, api, google, clientId, DEMO_NOW);
    expect(result).toEqual({ ok: true, fileId: "draft1" });
    const copy = calls.find((c) => c.url.includes("/copy?"))!;
    expect(copy.url).toContain("/prepared-template/copy");
    expect(copy.body).toMatchObject({ parents: ["folder1"] });
    expect(calls.some((c) => c.url.includes("/permissions") && c.method !== "GET")).toBe(false);
    // One batch of cell writes: the managed formulas go to the client tabs.
    const batches = calls.filter((c) => c.method === "POST" && c.url.endsWith(":batchUpdate"));
    expect(batches).toHaveLength(1);
    type CellRequest = { updateCells: { range: { sheetId: number }; rows: { values: { userEnteredValue?: { formulaValue?: string } }[] }[] } };
    const all = (batches[0].body as { requests: Partial<CellRequest>[] }).requests;
    const requests = all.filter((r): r is CellRequest => r.updateCells !== undefined);
    // The demo programme trains five days, so their Training Plan and Logbook rows are shown in the same batch, and
    // each tab's hand-made rule is replaced with the app's, last.
    const kinds = all.map((r) => Object.keys(r)[0]);
    expect(kinds.filter((k) => k === "updateDimensionProperties")).toHaveLength(10);
    expect(kinds.slice(-18)).toEqual(Array(9).fill(["deleteProtectedRange", "addProtectedRange"]).flat());
    expect(all.length - requests.length).toBe(28);
    expect(protectionProblems(protection.map((t) => ({ ...t, rules: fakeTabRules(t) })), OWNER)).toEqual([]);
    const formulaTabs = new Set(requests.filter((r) => r.updateCells.rows[0].values[0].userEnteredValue?.formulaValue !== undefined).map((r) => TABS[r.updateCells.range.sheetId]));
    expect([...formulaTabs].sort()).toEqual(["Daily Tracker", "Dashboard", "High Day", "Logbook", "Low Day", "Refeed Day", "Training Plan"]);
    expect(requests.filter((r) => r.updateCells.rows[0].values[0].userEnteredValue?.formulaValue !== undefined)).toHaveLength(316);
    // The read-back asks for every tab that was sent formulas as typed, so the formulas are compared too.
    const typed = calls.filter((c) => c.url.includes("valueRenderOption=FORMULA")).flatMap((c) => new URL(c.url).searchParams.getAll("ranges").map((r) => r.split("!")[0]));
    expect(typed.sort()).toEqual(["'Daily Tracker'", "'Dashboard'", "'High Day'", "'Logbook'", "'Low Day'", "'Refeed Day'", "'Training Plan'"]);
    // The client's show date and start date reach the draft's formulas (as sheet date serials).
    const formulas = requests.map((r) => r.updateCells.rows[0].values[0].userEnteredValue?.formulaValue);
    expect(formulas).toContain('=IF((46508)="","TBD",(46508))');
    expect(formulas).toContain('=IF((46272)="","",(46272))');
    const [row] = await db.select().from(schema.clients).where(eq(schema.clients.id, clientId));
    expect(row.sheetFileId).toBe("draft1");
    expect(row.sheetSharedAt).toBeNull();
    const [pv] = await db.select().from(schema.planVersions).where(eq(schema.planVersions.clientId, clientId)).orderBy(desc(schema.planVersions.version)).limit(1);
    expect(row.sheetPlanVersion).toBe(pv.version);
    expect(row.sheetWrittenAt).toEqual(DEMO_NOW);
    const audit = await db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "sheet.draft.make"));
    expect(audit).toHaveLength(1);
  });

  it("refuses a second draft without calling Google", async () => {
    await makeDraftForClient(db, fakeGoogle().api, google, clientId, DEMO_NOW);
    const { api, calls } = fakeGoogle();
    expect(await makeDraftForClient(db, api, google, clientId, DEMO_NOW)).toEqual({ ok: false, message: "This client already has a draft sheet." });
    expect(calls).toHaveLength(0);
  });

  it("refuses a client with no saved plan, and an unknown client", async () => {
    const { api, calls } = fakeGoogle();
    expect(await makeDraftForClient(db, api, google, noPlanId, DEMO_NOW)).toMatchObject({ ok: false, message: expect.stringMatching(/Save a plan first/) });
    expect(await makeDraftForClient(db, api, google, "not-an-id", DEMO_NOW)).toMatchObject({ ok: false, message: "That client no longer exists." });
    expect(calls).toHaveLength(0);
  });

  it("deletes the draft and records nothing when the read-back check fails", async () => {
    const { api, calls } = fakeGoogle({ readBack: "wrong" });
    const result = await makeDraftForClient(db, api, google, clientId, DEMO_NOW);
    expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/did not pass its read-back check.*The draft was deleted\./) });
    expect(calls[calls.length - 1]).toMatchObject({ method: "DELETE" });
    const [row] = await db.select().from(schema.clients).where(eq(schema.clients.id, clientId));
    expect(row.sheetFileId).toBeNull();
  });

  it("deletes the draft and records nothing when its protection is wrong after the batch", async () => {
    const { api, calls } = fakeGoogle({ afterRules: (tabs) => tabs[1].rules![0].editors!.users!.push("client@example.com") });
    const result = await makeDraftForClient(db, api, google, clientId, DEMO_NOW);
    expect(result).toEqual({ ok: false, message: 'The draft did not pass its read-back check (1 problem: tab "Daily Tracker" lets someone other than the coaching account edit it). The draft was deleted.' });
    expect(calls[calls.length - 1]).toMatchObject({ method: "DELETE" });
    expect(calls.some((c) => c.url.includes("/permissions") && c.method !== "GET")).toBe(false);
    const [row] = await db.select().from(schema.clients).where(eq(schema.clients.id, clientId));
    expect(row.sheetFileId).toBeNull();
  });

  it("deletes the draft and records nothing when the prepared template still has a Plan tab, as one made before the Plan tab went", async () => {
    const { api, calls } = fakeGoogle({ tabs: [...TABS, "Plan"] });
    const result = await makeDraftForClient(db, api, google, clientId, DEMO_NOW);
    expect(result).toEqual({ ok: false, message: 'The draft did not pass its read-back check (1 problem: unexpected tab "Plan"). The draft was deleted.' });
    // The values and formulas were written and read back as written: the Plan tab alone fails the draft.
    expect(calls.filter((c) => c.method === "POST" && c.url.endsWith(":batchUpdate"))).toHaveLength(1);
    expect(calls[calls.length - 1]).toMatchObject({ method: "DELETE" });
    expect(calls[calls.length - 1].url).toContain("/draft1");
    const [row] = await db.select().from(schema.clients).where(eq(schema.clients.id, clientId));
    expect([row.sheetFileId, row.sheetPlanVersion, row.sheetWrittenAt]).toEqual([null, null, null]);
    expect(await db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "sheet.draft.make"))).toEqual([]);
  });

  it("refuses writes that leave a managed formula out before any Google call, so no copy is made", async () => {
    const { planToClientFile: realWrites } = await vi.importActual<typeof import("./client-file")>("./client-file");
    vi.mocked(planToClientFile).mockImplementationOnce((...args) => {
      const writes = realWrites(...args);
      delete writes["Daily Tracker"].C3;
      return writes;
    });
    const { api, calls } = fakeGoogle();
    await expect(makeDraftForClient(db, api, google, clientId, DEMO_NOW)).rejects.toThrow(/^cannot build the sheet write: 1 managed formula cell is not written as a formula: Daily Tracker!C3$/);
    expect(calls).toHaveLength(0);
    expect((await db.select().from(schema.clients).where(eq(schema.clients.id, clientId)))[0].sheetFileId).toBeNull();
    // The real writes go through afterwards.
    expect(await makeDraftForClient(db, api, google, clientId, DEMO_NOW)).toEqual({ ok: true, fileId: "draft1" });
  });

  it("says to delete the file by hand when the cleanup delete fails too", async () => {
    const result = await makeDraftForClient(db, fakeGoogle({ readBack: "wrong", failDelete: true }).api, google, clientId, DEMO_NOW);
    expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/could not be deleted; delete the file named .* by hand/) });
  });

  it("deletes the draft when the read-back call itself fails", async () => {
    const { api, calls } = fakeGoogle({ failReadBack: true });
    const result = await makeDraftForClient(db, api, google, clientId, DEMO_NOW);
    expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/could not be checked or recorded.*503.*The draft was deleted\./) });
    expect(calls[calls.length - 1]).toMatchObject({ method: "DELETE" });
    expect((await db.select().from(schema.clients).where(eq(schema.clients.id, clientId)))[0].sheetFileId).toBeNull();
  });

  it("deletes the draft when recording it fails, naming the database's code and quoting nothing of the query", async () => {
    const failed = Object.assign(new Error('Failed query: update "clients" set "sheet_file_id" = $1 params: draft1'), { cause: { code: "40001" } });
    const failing = new Proxy(db, { get: (target, key, receiver) => (key === "transaction" ? async () => { throw failed; } : Reflect.get(target, key, receiver)) });
    const result = await makeDraftForClient(failing, fakeGoogle().api, google, clientId, DEMO_NOW);
    expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/could not be checked or recorded \(a database query failed \(40001\).*The draft was deleted\./) });
    expect(JSON.stringify(result)).not.toMatch(/sheet_file_id|params|draft1/);
  });

  it("deletes its copy and keeps the winner when another draft claimed the client first", async () => {
    const { api, calls } = fakeGoogle();
    const racing: GoogleApi = async (method, url, body) => {
      const out = await api(method, url, body);
      if (url.includes("/permissions")) await db.update(schema.clients).set({ sheetFileId: "winner" }).where(eq(schema.clients.id, clientId));
      return out;
    };
    const result = await makeDraftForClient(db, racing, google, clientId, DEMO_NOW);
    expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/at the same time/) });
    expect(calls[calls.length - 1]).toMatchObject({ method: "DELETE" });
    expect((await db.select().from(schema.clients).where(eq(schema.clients.id, clientId)))[0].sheetFileId).toBe("winner");
  });
});
