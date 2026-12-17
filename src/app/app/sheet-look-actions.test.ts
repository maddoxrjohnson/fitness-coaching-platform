import { drizzle } from "drizzle-orm/pglite";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "@/db/schema";
import { applyMigrations } from "@/db/migrate-sql";
import { testPg } from "@/db/test-pg";
import { FILES_KEY } from "@/lib/google/store";
import { SHEET_LOOK_MAX_DURATION_S } from "@/lib/sheet-look/limits";
import type { GoogleApi } from "@/lib/sheets/google-api-type";
import type { RestyleResult } from "@/lib/sheets/restyle";

// All data here is made up.

// Each refusal before the step must come before any database access, so the stand-in fails the test if it is touched.
const getDb = vi.fn(async (): Promise<unknown> => {
  throw new Error("the refusal should come before any database access");
});
vi.mock("@/db/client", () => ({ getDb }));
const requireCoach = vi.fn(async () => {});
const signedOut = () => Object.assign(new Error("signed out"), { digest: "NEXT_REDIRECT;replace;/sign-in;307;" });
vi.mock("@/lib/auth", () => ({ requireCoach }));
vi.mock("next/navigation", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/navigation")>()), redirect: () => {} }));
// Google never answers for real: a test that needs it gives the sign-in its own fake.
const loadGoogleApi = vi.fn<(src?: unknown, limits?: unknown) => Promise<GoogleApi>>(async () => {
  throw new Error("signed in to Google");
});
const loadGoogleSettings = vi.fn<(src?: unknown) => Promise<never>>(async () => {
  throw new Error("signed in to Google");
});
vi.mock("@/lib/sheets/google-api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/sheets/google-api")>()), loadGoogleApi, loadGoogleSettings }));
// The site is never asked whether the logo is live, and the restyle itself is a stand-in each test gives an answer.
const restyleSheet = vi.fn<(api: GoogleApi, fileId: string, opts: { apply: boolean; logoLive: boolean }) => Promise<RestyleResult>>();
vi.mock("@/lib/sheets/restyle", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/sheets/restyle")>()), logoUrlLive: async () => false, restyleSheet }));
vi.mock("@/lib/sheets/update-sheet", async (importOriginal) => {
  const m = await importOriginal<typeof import("@/lib/sheets/update-sheet")>();
  return { ...m, oneSheetWritePerClient: vi.fn(m.oneSheetWritePerClient) };
});

// The Dashboard details read, which a test may give answers that differ before the restyle and after.
vi.mock("@/lib/sheets/dashboard-read", async (importOriginal) => {
  const m = await importOriginal<typeof import("@/lib/sheets/dashboard-read")>();
  return { ...m, dashboardTabFromResponse: vi.fn(m.dashboardTabFromResponse), dashboardLayoutProblems: vi.fn(m.dashboardLayoutProblems), dashboardFromSheet: vi.fn(m.dashboardFromSheet) };
});

const { sheetLookAction } = await import("./sheet-look-actions");
const dashboardRead = await import("@/lib/sheets/dashboard-read");
const { compareRead } = await import("@/lib/sheet-look/steps");
const { GoogleTokenExpired } = await import("@/lib/sheets/google-api");
const updateSheet = await import("@/lib/sheets/update-sheet");

const ID = "00000000-0000-4000-8000-000000000001";
const IDLE = { status: "idle" as const };

function form(fields: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

const report = { tabs: [{ tab: "Dashboard", fills: [{ from: "#FFF2CC", to: "#E8EDE6", count: 4 }], text: [], borders: [], fonts: [], runs: [], conditional: [], charts: [], banding: [], tabColor: [], cellsChanged: 4, absentFontCells: 0 }], defaultFont: { from: "Calibri", to: "Rubik", count: 1 }, absentFontCells: 0, defaultFontNote: "default font Calibri -> Rubik", protectedRanges: [], words: [], otherYellow: [], externalImages: "not needed" as const, logoUpdated: false, logbookLayout: "already" as const };
const plan = (unmapped: string[] = []): RestyleResult["plan"] => ({ report, unmapped, requests: unmapped.length ? [] : [{ updateCells: {} }], batches: [], logo: "skipped" });
const applied: RestyleResult = { plan: plan(), applied: true, defaultFont: "set", afterApply: { requests: 0, unmapped: [], logo: "skipped", borderChanges: { count: 0, cells: [] }, protectionChanges: { count: 0, rules: [] } } };

beforeEach(() => {
  getDb.mockClear();
  loadGoogleApi.mockClear();
  loadGoogleSettings.mockClear();
  restyleSheet.mockReset();
  vi.mocked(updateSheet.oneSheetWritePerClient).mockClear();
  vi.mocked(dashboardRead.dashboardTabFromResponse).mockReset();
  vi.mocked(dashboardRead.dashboardLayoutProblems).mockReset();
  vi.mocked(dashboardRead.dashboardFromSheet).mockReset();
  vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
  vi.stubEnv("GOOGLE_STORE", "db");
});
afterEach(() => vi.unstubAllEnvs());

describe("refusals before the step", () => {
  // None of these may reach the database or Google.
  afterEach(() => {
    expect(getDb).not.toHaveBeenCalled();
    expect(loadGoogleApi).not.toHaveBeenCalled();
    expect(loadGoogleSettings).not.toHaveBeenCalled();
    expect(restyleSheet).not.toHaveBeenCalled();
  });

  it("stops at a refused sign-in, before anything else", async () => {
    requireCoach.mockRejectedValueOnce(signedOut());
    await expect(sheetLookAction(IDLE, form({ row: "template", mode: "check" }))).rejects.toThrow("signed out");
  });

  it("refuses every press in the demo", async () => {
    vi.stubEnv("DATABASE_URL", "");
    for (const mode of ["check", "copy", "restyle"]) expect(await sheetLookAction(IDLE, form({ row: "template", mode }))).toEqual({ status: "error", message: "Sheets cannot be restyled in the demo." });
  });

  it("refuses a form it cannot read: an unknown press or row", async () => {
    const unreadable = { status: "error", message: "The form could not be read. Reload the page and try again." };
    expect(await sheetLookAction(IDLE, form({ row: "template", mode: "apply" }))).toEqual(unreadable);
    expect(await sheetLookAction(IDLE, form({ mode: "check" }))).toEqual(unreadable);
    for (const row of ["master", "client:", "client:not-an-id", ID, "fileId:abc"]) expect(await sheetLookAction(IDLE, form({ row, mode: "check" }))).toEqual(unreadable);
  });
});

describe("the presses on a database", () => {
  let pg: ReturnType<typeof testPg> | undefined;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let clientId: string;
  const calls: string[] = [];
  const fakeApi: GoogleApi = async (method, url) => {
    calls.push(`${method} ${url}`);
    if (url.includes("fields=parents")) return { parents: ["private-folder"] };
    if (url.endsWith("/copy?supportsAllDrives=true")) return { id: "copy-file-1" };
    if (url.includes("/permissions")) return { permissions: [{ type: "user", role: "owner", emailAddress: "coach@example.com" }] };
    return {};
  };

  beforeEach(async () => {
    const p = testPg();
    pg = p;
    await applyMigrations((q) => p.exec(q));
    db = drizzle(p, { schema });
    [{ id: clientId }] = await db.insert(schema.clients).values({ displayName: "Sam Fiction", timezone: "America/New_York", sheetFileId: "client-file-1" }).returning({ id: schema.clients.id });
    await db.insert(schema.coachSettings).values({ key: FILES_KEY, value: { templateId: "template-file-1", testSheetId: "test-file-1" } });
    getDb.mockImplementation(async () => db);
    calls.length = 0;
  });
  afterEach(async () => {
    getDb.mockReset();
    getDb.mockImplementation(async () => {
      throw new Error("the refusal should come before any database access");
    });
    await pg?.close();
    pg = undefined;
  });

  it("refuses a client that is gone, one with no linked sheet, and an app file that is not set up, without signing in", async () => {
    expect(await sheetLookAction(IDLE, form({ row: `client:${ID}`, mode: "check" }))).toEqual({ status: "error", mode: "check", message: "That client no longer exists." });
    const [{ id: unlinked }] = await db.insert(schema.clients).values({ displayName: "Alex Example", timezone: "UTC" }).returning({ id: schema.clients.id });
    expect(await sheetLookAction(IDLE, form({ row: `client:${unlinked}`, mode: "restyle" }))).toEqual({ status: "error", mode: "restyle", message: "This client has no linked sheet." });
    expect(await sheetLookAction(IDLE, form({ row: "prepared", mode: "copy" }))).toMatchObject({ status: "error", mode: "copy", message: expect.stringMatching(/^The prepared template is not set up/) });
    expect(loadGoogleApi).not.toHaveBeenCalled();
    expect(loadGoogleSettings).not.toHaveBeenCalled();
  });

  it("checks the file the row stands for, looked up on the server, never one the form names, with every call ended a minute before the page's limit", async () => {
    loadGoogleApi.mockImplementation(async () => fakeApi);
    restyleSheet.mockResolvedValue({ plan: plan(), applied: false });
    const before = Date.now();
    const state = await sheetLookAction(IDLE, form({ row: `client:${clientId}`, mode: "check", fileId: "someone-elses-file" }));
    expect(state).toMatchObject({ status: "done", mode: "check", outcome: { ok: true, plan: { unmapped: [], requests: 1, logo: "skipped" } } });
    expect(state.message).toMatch(/^Restyle would change 4 cells in 1 request\. Nothing was written\.$/);
    expect(restyleSheet).toHaveBeenLastCalledWith(fakeApi, "client-file-1", { apply: false, logoLive: false });
    await sheetLookAction(IDLE, form({ row: "template", mode: "check" }));
    expect(restyleSheet).toHaveBeenLastCalledWith(fakeApi, "template-file-1", { apply: false, logoLive: false });
    const [[src, limits]] = loadGoogleApi.mock.calls as [unknown, { until: Date }][];
    expect(src).toEqual({ db });
    const left = limits.until.getTime() - before;
    expect(left).toBeGreaterThanOrEqual((SHEET_LOOK_MAX_DURATION_S - 60) * 1000);
    expect(left).toBeLessThan((SHEET_LOOK_MAX_DURATION_S - 60) * 1000 + 5_000);
    // A check never takes the client's sheet-write hold.
    expect(updateSheet.oneSheetWritePerClient).not.toHaveBeenCalled();
  });

  it("names the Logbook's layout and the logo's picture when a check finds no cell to change but requests to send", async () => {
    loadGoogleApi.mockImplementation(async () => fakeApi);
    const noCells = { ...report, tabs: [{ ...report.tabs[0], cellsChanged: 0 }], logbookLayout: "changed" as const, logoUpdated: true };
    restyleSheet.mockResolvedValue({ plan: { ...plan(), report: noCells }, applied: false });
    expect((await sheetLookAction(IDLE, form({ row: "test", mode: "check" }))).message).toBe("Restyle would change 0 cells, plus the Logbook's phone layout and the logo's picture, in 1 request. Nothing was written.");
    restyleSheet.mockResolvedValue({ plan: { ...plan(), report: { ...noCells, logoUpdated: false } }, applied: false });
    expect((await sheetLookAction(IDLE, form({ row: "test", mode: "check" }))).message).toBe("Restyle would change 0 cells, plus the Logbook's phone layout, in 1 request. Nothing was written.");
  });

  it("says plainly when a check stops on something unmapped", async () => {
    loadGoogleApi.mockImplementation(async () => fakeApi);
    restyleSheet.mockResolvedValue({ plan: plan(["Dashboard!B4 fill #123456"]), applied: false });
    expect(await sheetLookAction(IDLE, form({ row: "test", mode: "check" }))).toMatchObject({
      status: "done",
      message: "Stopped: 1 thing outside the mapping, so nothing would change.",
      outcome: { ok: false, plan: { unmapped: ["Dashboard!B4 fill #123456"] } },
    });
  });

  it("refuses a restyle the server's own check stops on, having written nothing", async () => {
    loadGoogleApi.mockImplementation(async () => fakeApi);
    restyleSheet.mockResolvedValue({ plan: plan(["Dashboard!B4 fill #123456"]), applied: false });
    expect(await sheetLookAction(IDLE, form({ row: "template", mode: "restyle" }))).toMatchObject({
      status: "done",
      mode: "restyle",
      message: "Stopped: 1 thing outside the mapping, so nothing was changed.",
      outcome: { ok: false, applied: false },
    });
    expect(restyleSheet).toHaveBeenCalledWith(fakeApi, "template-file-1", { apply: true, logoLive: false });
  });

  it("restyles a client's sheet only under the client's one-sheet-write hold", async () => {
    loadGoogleApi.mockImplementation(async () => fakeApi);
    restyleSheet.mockResolvedValue(applied);
    expect(await sheetLookAction(IDLE, form({ row: `client:${clientId}`, mode: "restyle" }))).toMatchObject({
      status: "done",
      message: "Restyled: a fresh check finds nothing left to do.",
      outcome: { ok: true, applied: true, defaultFont: "set", afterApply: { requests: 0 } },
    });
    expect(updateSheet.oneSheetWritePerClient).toHaveBeenCalledWith(clientId, expect.anything(), expect.any(Function));

    // While an Update sheet (say) holds the client's sheet, the restyle does not run.
    restyleSheet.mockClear();
    let release = () => {};
    const held = updateSheet.oneSheetWritePerClient(clientId, null, () => new Promise<null>((done) => (release = () => done(null))));
    expect(await sheetLookAction(IDLE, form({ row: `client:${clientId}`, mode: "restyle" }))).toMatchObject({ status: "done", message: "A sheet write for this client is already running.", outcome: { ok: false } });
    expect(restyleSheet).not.toHaveBeenCalled();
    release();
    await held;
  });

  it("fails a restyle, and a trial copy, whose protection rules changed, naming how many", async () => {
    const locked: RestyleResult = { ...applied, afterApply: { ...applied.afterApply!, protectionChanges: { count: 2, rules: ["Daily Tracker rule 2", "Logbook rule 1"] } } };
    loadGoogleApi.mockImplementation(async () => fakeApi);
    restyleSheet.mockResolvedValue(locked);
    expect(await sheetLookAction(IDLE, form({ row: "template", mode: "restyle" }))).toMatchObject({
      message: "Restyled: a fresh check finds nothing left to do; 2 protection rules changed which cells clients can edit or who can edit; restore them from Version history (File > Version history).",
      outcome: { ok: false, afterApply: { protectionChanges: { count: 2 } } },
    });
    loadGoogleSettings.mockImplementation(async () => ({ api: fakeApi, preparedId: "prepared-file-1", allowedEmails: [] }) as never);
    const copy = await sheetLookAction(IDLE, form({ row: "test", mode: "copy" }));
    expect(copy.outcome?.ok).toBe(false);
    expect(copy.message).toContain("2 protection rules changed which cells clients can edit or who can edit; look at them before restyling the sheet itself");
    // On a client's own sheet, Update sheet puts the app's protection back.
    const client = await sheetLookAction(IDLE, form({ row: `client:${clientId}`, mode: "restyle" }));
    expect(client.outcome?.ok).toBe(false);
    expect(client.message).toContain("2 protection rules changed which cells clients can edit or who can edit; press Update sheet for this client to reset it");
  });

  it("says, after a timed-out batch, which protection rules had already changed and how to put them right", async () => {
    // Imported here: importing the mocked module at the top would run its mock factory before `restyleSheet` exists.
    const { RestyleBatchError } = await import("@/lib/sheets/restyle");
    const timedOut = () => new RestyleBatchError("restyling failed at batch 2 of 3", Object.assign(new Error("aborted"), { name: "TimeoutError" }), ["Daily Tracker rule 2"]);
    const note = (remedy: string) => `Before it stopped, 1 protection rule changed which cells clients can edit or who can edit (Daily Tracker rule 2); ${remedy}.`;
    loadGoogleApi.mockImplementation(async () => fakeApi);
    restyleSheet.mockRejectedValue(timedOut());
    const client = await sheetLookAction(IDLE, form({ row: `client:${clientId}`, mode: "restyle" }));
    expect(client.outcome?.ok).toBe(false);
    expect(client.message).toMatch(/may still be applying the restyle.*Press Check again: a second run picks up where it stopped\./);
    expect(client.message).toContain(note("press Update sheet for this client to reset it"));
    const template = await sheetLookAction(IDLE, form({ row: "template", mode: "restyle" }));
    expect(template.message).toContain(note("restore them from Version history (File > Version history)"));
    loadGoogleSettings.mockImplementation(async () => ({ api: fakeApi, preparedId: "prepared-file-1", allowedEmails: [] }) as never);
    const copy = await sheetLookAction(IDLE, form({ row: `client:${clientId}`, mode: "copy" }));
    expect(copy.outcome?.ok).toBe(false);
    expect(copy.message).toMatch(/may still be applying the restyle to the copy.*then trash it\./);
    expect(copy.message).toContain(note("look at them before restyling the sheet itself"));
    // No rule changed, no note.
    restyleSheet.mockRejectedValue(new RestyleBatchError("restyling failed at batch 2 of 3", new Error("500 boom")));
    expect((await sheetLookAction(IDLE, form({ row: "template", mode: "restyle" }))).message).not.toContain("protection rule");
  });

  it("says a timed-out restyle may still be applying, and to check again", async () => {
    loadGoogleApi.mockImplementation(async () => fakeApi);
    restyleSheet.mockRejectedValue(new Error("restyling failed at batch 2 of 3", { cause: Object.assign(new Error("aborted"), { name: "TimeoutError" }) }));
    const state = await sheetLookAction(IDLE, form({ row: "template", mode: "restyle" }));
    expect(state).toMatchObject({ status: "done", outcome: { ok: false } });
    expect(state.message).toMatch(/may still be applying the restyle.*Press Check again: a second run picks up where it stopped\./);
  });

  it("restyles a private copy with the server's settings, and gives its link even when the restyle fails part-way", async () => {
    loadGoogleSettings.mockImplementation(async () => ({ api: fakeApi, preparedId: "prepared-file-1", allowedEmails: [] }) as never);
    loadGoogleApi.mockImplementation(async () => fakeApi);
    restyleSheet.mockRejectedValue(new Error("restyling failed at batch 1 of 2; 0 batches before it were applied"));
    const state = await sheetLookAction(IDLE, form({ row: `client:${clientId}`, mode: "copy" }));
    expect(state).toMatchObject({ status: "done", mode: "copy", outcome: { ok: false, copy: { url: "https://docs.google.com/spreadsheets/d/copy-file-1/edit", private: true } } });
    expect(state.message).toMatch(/^The restyle of the copy did not finish/);
    // Copied from the client's own file into the private folder, under a name without the client's.
    const copied = calls.find((c) => c.includes("/copy?"));
    expect(copied).toBe("POST https://www.googleapis.com/drive/v3/files/client-file-1/copy?supportsAllDrives=true");
    expect(state.outcome?.copy?.name).not.toContain("Sam");
    expect(restyleSheet).toHaveBeenCalledWith(fakeApi, "copy-file-1", { apply: true, logoLive: false });
    expect(loadGoogleSettings.mock.calls).toEqual([[{ db }]]);
    expect(updateSheet.oneSheetWritePerClient).not.toHaveBeenCalled();
  });

  it("runs the app's sheet reads on a client's copy before and after the restyle", async () => {
    loadGoogleSettings.mockImplementation(async () => ({ api: fakeApi, preparedId: "prepared-file-1", allowedEmails: [] }) as never);
    loadGoogleApi.mockImplementation(async () => fakeApi);
    restyleSheet.mockResolvedValue(applied);
    const state = await sheetLookAction(IDLE, form({ row: `client:${clientId}`, mode: "copy" }));
    expect(state.outcome?.reads?.map((r) => r.part)).toEqual(["Dashboard details", "day notes", "training", "supplements", "standard texts"]);
    // Five reads of the copy before, and five after; of the client's own file only its "Allow access", read for the copy.
    const sourceRead = "GET https://sheets.googleapis.com/v4/spreadsheets/client-file-1?fields=properties(importFunctionsExternalUrlAccessAllowed)";
    expect(calls.filter((c) => c === sourceRead)).toHaveLength(1);
    const reads = calls.filter((c) => c.startsWith("GET https://sheets.googleapis.com/") && c !== sourceRead);
    expect(reads).toHaveLength(10);
    expect(reads.every((c) => c.includes("/copy-file-1?"))).toBe(true);
    // The fake answers nothing, so no read could run before the restyle: none is compared, and none is said to pass.
    expect(state.outcome?.reads?.every((r) => r.status === "not compared")).toBe(true);
    expect(state.outcome).toMatchObject({ ok: true });
    expect(state.message).toContain("5 sheet reads not compared");
    expect(state.message).not.toMatch(/every sheet read|passes/);
    expect(state.outcome?.copy?.url).toBe("https://docs.google.com/spreadsheets/d/copy-file-1/edit");
  });

  it("deletes a copy that turns out to be shared, and restyles nothing", async () => {
    const shared: GoogleApi = async (method, url, body) => (url.includes("/permissions") ? { permissions: [{ type: "anyone", role: "reader" }] } : fakeApi(method, url, body));
    loadGoogleSettings.mockImplementation(async () => ({ api: fakeApi, preparedId: "prepared-file-1", allowedEmails: [] }) as never);
    loadGoogleApi.mockImplementation(async () => shared);
    const state = await sheetLookAction(IDLE, form({ row: "template", mode: "copy" }));
    expect(state).toMatchObject({ status: "done", outcome: { ok: false } });
    expect(state.outcome?.copy).toBeUndefined();
    expect(state.message).toMatch(/The copy was deleted\.$/);
    expect(calls).toContain("DELETE https://www.googleapis.com/drive/v3/files/copy-file-1?supportsAllDrives=true");
    expect(restyleSheet).not.toHaveBeenCalled();
  });

  /** The Dashboard details read answering `before` on the copy before the restyle and `after` after it; the other reads fail to read both times. */
  const dashboardAnswers = (before: { layout?: string[]; problems?: string[] }, after: { layout?: string[]; problems?: string[] }) => {
    vi.mocked(dashboardRead.dashboardTabFromResponse).mockImplementation(() => ({ rows: [] }));
    vi.mocked(dashboardRead.dashboardLayoutProblems)
      .mockImplementationOnce(() => before.layout ?? [])
      .mockImplementationOnce(() => after.layout ?? []);
    const read = (problems: string[] = []) => ({ problems, sheet: {} }) as unknown as ReturnType<typeof dashboardRead.dashboardFromSheet>;
    vi.mocked(dashboardRead.dashboardFromSheet).mockImplementationOnce(() => read(before.problems)).mockImplementationOnce(() => read(after.problems));
  };
  const copyOnClient = async () => {
    loadGoogleSettings.mockImplementation(async () => ({ api: fakeApi, preparedId: "prepared-file-1", allowedEmails: [] }) as never);
    loadGoogleApi.mockImplementation(async () => fakeApi);
    restyleSheet.mockResolvedValue(applied);
    return sheetLookAction(IDLE, form({ row: `client:${clientId}`, mode: "copy" }));
  };

  it("fails a copy when the restyle adds a problem to a read", async () => {
    dashboardAnswers({}, { problems: ["Dashboard!B4 holds text formatted in part"] });
    const state = await copyOnClient();
    expect(state.outcome?.reads?.[0]).toMatchObject({ part: "Dashboard details", status: "fails", added: ["Dashboard!B4 holds text formatted in part"] });
    expect(state.outcome?.ok).toBe(false);
    expect(state.message).toContain("1 sheet read failed on the copy");
  });

  it("says no new problems, not passes, for a read the sheet failed before the restyle", async () => {
    dashboardAnswers({ problems: ["Dashboard!B5 holds a smart chip"] }, {});
    const state = await copyOnClient();
    expect(state.outcome?.reads?.[0]).toMatchObject({ status: "no new problems", before: ["Dashboard!B5 holds a smart chip"], added: [] });
    expect(state.outcome?.ok).toBe(true);
    expect(state.message).toContain("1 sheet read found no new problems on the copy");
  });

  it("does not compare a read whose layout already differed before the restyle", async () => {
    dashboardAnswers({ layout: ["Dashboard!A4 reads differently"] }, { layout: ["Dashboard!A4 reads differently"] });
    const state = await copyOnClient();
    expect(state.outcome?.reads?.[0]).toMatchObject({ status: "not compared", note: expect.stringContaining("already fails this read's layout"), added: [] });
    expect(state.message).toContain("5 sheet reads not compared");
  });

  it("passes a clean copy of an app file, saying no reads ran", async () => {
    loadGoogleSettings.mockImplementation(async () => ({ api: fakeApi, preparedId: "prepared-file-1", allowedEmails: [] }) as never);
    loadGoogleApi.mockImplementation(async () => fakeApi);
    restyleSheet.mockResolvedValue(applied);
    const state = await sheetLookAction(IDLE, form({ row: "test", mode: "copy" }));
    expect(state).toMatchObject({ status: "done", outcome: { ok: true, copy: { private: true } } });
    expect(state.message).toBe("The copy was restyled: a fresh check finds nothing left to do; sheet reads are for client sheets, so none ran. Open it on a computer and on a phone, then trash it.");
    expect(state.outcome?.copy?.name).toMatch(/^LOOK TRIAL COPY \(delete me\) Test sheet \d{4}-\d{2}-\d{2} [0-9a-f]{4}$/);
    expect(restyleSheet).toHaveBeenCalledWith(fakeApi, "copy-file-1", { apply: true, logoLive: false });
  });

  it("gives the link of a copy whose sharing could not be read, as maybe shared", async () => {
    const unreadable: GoogleApi = async (method, url, body) => {
      if (url.includes("/permissions")) throw new Error("GET permissions -> 500");
      return fakeApi(method, url, body);
    };
    loadGoogleSettings.mockImplementation(async () => ({ api: fakeApi, preparedId: "prepared-file-1", allowedEmails: [] }) as never);
    loadGoogleApi.mockImplementation(async () => unreadable);
    const state = await sheetLookAction(IDLE, form({ row: "template", mode: "copy" }));
    expect(state.outcome).toMatchObject({ ok: false, copy: { url: "https://docs.google.com/spreadsheets/d/copy-file-1/edit", private: false } });
    expect(state.message).toMatch(/It may be shared: delete it now\.$/);
    expect(restyleSheet).not.toHaveBeenCalled();
  });

  it("gives the link of a shared copy it could not delete, to delete now", async () => {
    const stuck: GoogleApi = async (method, url, body) => {
      if (url.includes("/permissions")) return { permissions: [{ type: "anyone", role: "reader" }] };
      if (method === "DELETE") throw new Error("DELETE -> 403");
      return fakeApi(method, url, body);
    };
    loadGoogleSettings.mockImplementation(async () => ({ api: fakeApi, preparedId: "prepared-file-1", allowedEmails: [] }) as never);
    loadGoogleApi.mockImplementation(async () => stuck);
    const state = await sheetLookAction(IDLE, form({ row: "template", mode: "copy" }));
    expect(state.outcome).toMatchObject({ ok: false, copy: { private: false } });
    expect(state.message).toMatch(/It could not be deleted: delete it now\.$/);
    expect(restyleSheet).not.toHaveBeenCalled();
  });

  it("finds nothing to restyle when a check has no requests, even with the default font not Rubik", async () => {
    loadGoogleApi.mockImplementation(async () => fakeApi);
    restyleSheet.mockResolvedValue({ plan: { ...plan(), requests: [] }, applied: false });
    expect(await sheetLookAction(IDLE, form({ row: "template", mode: "check" }))).toMatchObject({
      status: "done",
      message: "Already in the new look (the default font is still Calibri; Google may not allow changing it): nothing to restyle. Nothing was written.",
      outcome: { ok: true, plan: { requests: 0 } },
    });
  });

  it("shows an expired Google connection as itself, and any other failure without the failed query", async () => {
    loadGoogleApi.mockImplementationOnce(async () => {
      throw new GoogleTokenExpired("db");
    });
    expect(await sheetLookAction(IDLE, form({ row: "template", mode: "check" }))).toEqual({
      status: "error",
      mode: "check",
      message: "The Google connection has expired or was removed. Reconnect Google on Settings.",
    });
    loadGoogleApi.mockImplementationOnce(async () => {
      throw Object.assign(new Error("Failed query: select * from clients\nparams: Sam Fiction"), { cause: { code: "57014" } });
    });
    const failed = await sheetLookAction(IDLE, form({ row: `client:${clientId}`, mode: "restyle" }));
    expect(failed).toMatchObject({ status: "error", message: expect.stringMatching(/^The step could not finish: a database query failed \(57014\)/) });
    expect(failed.message).not.toContain("Sam");
  });
});

describe("comparing a read before and after the restyle", () => {
  const ran = (problems: string[] = [], layout: string[] = []) => ({ part: "training", layout, problems });
  it("passes with no problems either side, and fails on a new one", () => {
    expect(compareRead("training", ran(), ran())).toMatchObject({ status: "passes", added: [] });
    expect(compareRead("training", ran(["a"]), ran(["a", "b"]))).toMatchObject({ status: "fails", added: ["b"] });
    // A layout that differs only after the restyle is the restyle's doing.
    expect(compareRead("training", ran(), ran([], ["Training Plan!A1 differs"]))).toMatchObject({ status: "fails", added: ["Training Plan!A1 differs"] });
  });
  it("says no new problems for a read failing before but not after, or the same after", () => {
    expect(compareRead("training", ran(["a"]), ran())).toMatchObject({ status: "no new problems", added: [] });
    expect(compareRead("training", ran(["a"]), ran(["a"]))).toMatchObject({ status: "no new problems" });
  });
  it("does not compare a read that never ran before, and fails one that could not run after", () => {
    expect(compareRead("training", ran([], ["x"]), ran([], ["x"]))).toMatchObject({ status: "not compared" });
    expect(compareRead("training", { part: "training", error: "500" }, ran())).toMatchObject({ status: "not compared", note: expect.stringContaining("(500)") });
    expect(compareRead("training", ran(), { part: "training", error: "timeout" })).toMatchObject({ status: "fails", error: "timeout" });
  });
});

describe("the page's time limit", () => {
  it("is the number the action counts its deadline from", () => {
    const page = readFileSync(new URL("./settings/sheet-look/page.tsx", import.meta.url), "utf8");
    expect(page.match(/^export const maxDuration = (\d+);$/m)?.[1]).toBe(String(SHEET_LOOK_MAX_DURATION_S));
  });
});
