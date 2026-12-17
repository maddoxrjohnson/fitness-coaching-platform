import { drizzle } from "drizzle-orm/pglite";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "@/db/schema";
import { applyMigrations } from "@/db/migrate-sql";
import { testPg } from "@/db/test-pg";
import { BRING_IN_MAX_DURATION_S } from "@/lib/bring-in/limits";
import type { GoogleApi } from "@/lib/sheets/google-api-type";

// All data here is made up.

// Each refusal before the step must come before any database access, so the stand-in fails the test if it is touched.
const getDb = vi.fn(async (): Promise<unknown> => {
  throw new Error("the refusal should come before any database access");
});
vi.mock("@/db/client", () => ({ getDb }));
const requireCoach = vi.fn(async () => {});
const signedOut = () => Object.assign(new Error("signed out"), { digest: "NEXT_REDIRECT;replace;/sign-in;307;" });
vi.mock("@/lib/auth", () => ({ requireCoach }));
const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath }));
// The real unstable_rethrow, which the actions' wrapper (src/lib/log/safe-action.ts) calls.
vi.mock("next/navigation", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/navigation")>()), redirect: () => {} }));
// Google never answers for real: a test that needs it gives the sign-in its own fake.
// Typed with the real ones' parameters, so a test can read what the sign-in was given.
const loadGoogleApi = vi.fn<(src?: unknown, limits?: unknown) => Promise<GoogleApi>>(async () => {
  throw new Error("signed in to Google");
});
const loadGoogleSettings = vi.fn<(src?: unknown) => Promise<never>>(async () => {
  throw new Error("signed in to Google");
});
vi.mock("@/lib/sheets/google-api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/sheets/google-api")>()), loadGoogleApi, loadGoogleSettings }));
// The real steps, which a test may replace once to stand for a sheet that reads clean.
vi.mock("@/lib/bring-in/steps", async (importOriginal) => {
  const m = await importOriginal<typeof import("@/lib/bring-in/steps")>();
  return { ...m, readPlan: vi.fn(m.readPlan), convertCheck: vi.fn(m.convertCheck), convertApply: vi.fn(m.convertApply), convertTrialCopy: vi.fn(m.convertTrialCopy) };
});

const { convertSheetAction, importHistoryAction, readPartAction, readPlanAction, trialCopyAction } = await import("./bring-in-actions");
const steps = await import("@/lib/bring-in/steps");
const { GoogleTokenExpired } = await import("@/lib/sheets/google-api");

const ID = "00000000-0000-4000-8000-000000000001";
const IDLE = { status: "idle" as const };

function form(fields: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

beforeEach(() => {
  getDb.mockClear();
  loadGoogleApi.mockClear();
  loadGoogleSettings.mockClear();
  revalidatePath.mockClear();
  vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
});
afterEach(() => vi.unstubAllEnvs());

describe("refusals before the step", () => {
  // None of these may reach the database or Google, or revalidate a page.
  afterEach(() => {
    expect(getDb).not.toHaveBeenCalled();
    expect(loadGoogleApi).not.toHaveBeenCalled();
    expect(loadGoogleSettings).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  const every = [
    () => readPlanAction(IDLE, form({ clientId: ID, mode: "check" })),
    () => importHistoryAction(IDLE, form({ clientId: ID, mode: "check" })),
    () => convertSheetAction(IDLE, form({ clientId: ID, mode: "save" })),
    () => trialCopyAction(IDLE, form({ clientId: ID, mode: "copy" })),
    () => readPartAction(IDLE, form({ clientId: ID, mode: "check", part: "training" })),
  ];

  it("stops at a refused sign-in, before anything else", async () => {
    for (const press of every) {
      requireCoach.mockRejectedValueOnce(signedOut());
      await expect(press()).rejects.toThrow("signed out");
    }
  });

  it("refuses every step in the demo", async () => {
    vi.stubEnv("DATABASE_URL", ""); // no database URL is what makes it the demo
    for (const press of every) expect(await press()).toEqual({ status: "error", message: "Sheets cannot be brought in in the demo." });
  });

  it("refuses a bad client id, and a form it cannot read", async () => {
    expect(await readPlanAction(IDLE, form({ clientId: "not-an-id", mode: "check" }))).toEqual({ status: "error", message: "That client no longer exists." });
    expect(await readPartAction(IDLE, form({ mode: "check", part: "training" }))).toEqual({ status: "error", message: "That client no longer exists." });
    const unreadable = { status: "error", message: "The form could not be read. Reload the page and try again." };
    expect(await readPlanAction(IDLE, form({ clientId: ID, mode: "apply" }))).toEqual(unreadable);
    expect(await importHistoryAction(IDLE, form({ clientId: ID }))).toEqual(unreadable);
    // The trial copy is its own press, never a check or a save.
    expect(await trialCopyAction(IDLE, form({ clientId: ID, mode: "save" }))).toEqual(unreadable);
    expect(await readPartAction(IDLE, form({ clientId: ID, mode: "check", part: "food" }))).toEqual(unreadable);
    expect(await readPartAction(IDLE, form({ clientId: ID, mode: "check" }))).toEqual(unreadable);
  });

});

describe("the steps on a database", () => {
  let pg: ReturnType<typeof testPg> | undefined;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let clientId: string;

  beforeEach(async () => {
    const p = testPg();
    pg = p;
    await applyMigrations((q) => p.exec(q));
    db = drizzle(p, { schema });
    [{ id: clientId }] = await db.insert(schema.clients).values({ displayName: "Sam Fiction", timezone: "America/New_York", sheetFileId: "client-file-1" }).returning({ id: schema.clients.id });
    getDb.mockImplementation(async () => db);
  });
  afterEach(async () => {
    getDb.mockReset();
    getDb.mockImplementation(async () => {
      throw new Error("the refusal should come before any database access");
    });
    await pg?.close();
    pg = undefined;
  });

  it("passes a step's own out-of-turn refusal through, without signing in to Google", async () => {
    expect(await importHistoryAction(IDLE, form({ clientId, mode: "check" }))).toMatchObject({
      status: "done",
      mode: "check",
      message: "Read the plan first: the history import adds to plan v1.",
      result: { ok: false, problems: ["Read the plan first: the history import adds to plan v1."] },
    });
    expect(await readPartAction(IDLE, form({ clientId, mode: "save", part: "supplements" }))).toMatchObject({
      status: "done",
      mode: "save",
      result: { ok: false },
      message: expect.stringMatching(/^Convert the sheet first: /),
    });
    expect(await convertSheetAction(IDLE, form({ clientId, mode: "save" }))).toMatchObject({
      status: "done",
      message: "Import the coaching history first: converting deletes the Coaching tab it is read from.",
      result: { ok: false },
    });
    expect(await trialCopyAction(IDLE, form({ clientId, mode: "copy" }))).toMatchObject({ status: "done", mode: "copy", result: { ok: false } });
    expect(loadGoogleApi).not.toHaveBeenCalled();
    expect(loadGoogleSettings).not.toHaveBeenCalled();
    expect(await db.select().from(schema.planVersions)).toHaveLength(0);
  });

  it("runs a check and a save with the server's Google connection, and revalidates the pages only after the save", async () => {
    const calls: string[] = [];
    const fakeApi: GoogleApi = async (method, url) => {
      calls.push(`${method} ${url}`);
      return {};
    };
    // One sign-in for the check and one for the save.
    loadGoogleApi.mockImplementationOnce(async () => fakeApi).mockImplementationOnce(async () => fakeApi);
    const clean = (message: string) => ({ ok: true, message, lines: ["layout: matches"], counts: { computedCells: 12 }, problems: [], warnings: ["a note"] });
    vi.mocked(steps.readPlan).mockImplementationOnce(async (_db, connect, id, mode) => {
      await (await connect())("GET", `https://sheets.example/${id}/${mode}`);
      return clean("Save would save this as plan version 1. Nothing was written.");
    });
    expect(await readPlanAction(IDLE, form({ clientId, mode: "check" }))).toEqual({
      status: "done",
      mode: "check",
      message: "Save would save this as plan version 1. Nothing was written.",
      result: clean("Save would save this as plan version 1. Nothing was written."),
    });
    expect(revalidatePath).not.toHaveBeenCalled();

    vi.mocked(steps.readPlan).mockImplementationOnce(async (_db, connect, id, mode) => {
      await (await connect())("GET", `https://sheets.example/${id}/${mode}`);
      return clean("Saved as plan version 1.");
    });
    expect(await readPlanAction(IDLE, form({ clientId, mode: "save" }))).toMatchObject({ status: "done", mode: "save", result: { ok: true } });
    expect(calls).toEqual([`GET https://sheets.example/${clientId}/check`, `GET https://sheets.example/${clientId}/save`]);
    // Signed in with the database's Google connection.
    expect(loadGoogleApi.mock.calls).toEqual([
      [{ db }, { until: expect.any(Date) }],
      [{ db }, { until: expect.any(Date) }],
    ]);
    expect(revalidatePath).toHaveBeenCalledWith(`/app/clients/${clientId}/bring-in`);
    expect(revalidatePath).toHaveBeenCalledWith("/app");
  });

  it("gives the trial copy's link apart from the report, signed in with the server's settings", async () => {
    const copy = { name: "Copy of a test sheet", url: "https://docs.google.com/spreadsheets/d/copy-1/edit", private: true };
    loadGoogleSettings.mockImplementationOnce(async () => ({ api: async () => ({}) }) as never);
    vi.mocked(steps.convertTrialCopy).mockImplementationOnce(async (_db, connect) => {
      await connect();
      return { ok: true, message: "Copy converted and read back.", lines: [], counts: { cellsWritten: 3 }, problems: [], warnings: [], copy };
    });
    const state = await trialCopyAction(IDLE, form({ clientId, mode: "copy" }));
    expect(state).toEqual({
      status: "done",
      mode: "copy",
      message: "Copy converted and read back.",
      result: { ok: true, message: "Copy converted and read back.", lines: [], counts: { cellsWritten: 3 }, problems: [], warnings: [] },
      copy,
    });
    expect(loadGoogleSettings.mock.calls).toEqual([[{ db }]]);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("runs only the conversion Check for a Check, and only Apply for Apply", async () => {
    const answer = (message: string) => async () => ({ ok: true, message, lines: [], counts: {}, problems: [], warnings: [], backupId: null, sheetChanged: false });
    vi.mocked(steps.convertCheck).mockClear().mockImplementationOnce(answer("Nothing blocks the conversion. Nothing was written."));
    vi.mocked(steps.convertApply).mockClear().mockImplementationOnce(answer("Converted."));
    expect(await convertSheetAction(IDLE, form({ clientId, mode: "check" }))).toMatchObject({ status: "done", mode: "check", message: "Nothing blocks the conversion. Nothing was written." });
    expect(steps.convertCheck).toHaveBeenCalledTimes(1);
    expect(steps.convertApply).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();

    expect(await convertSheetAction(IDLE, form({ clientId, mode: "save" }))).toMatchObject({ status: "done", mode: "save", message: "Converted." });
    expect(steps.convertCheck).toHaveBeenCalledTimes(1);
    expect(steps.convertApply).toHaveBeenCalledTimes(1);
    expect(revalidatePath).toHaveBeenCalledWith(`/app/clients/${clientId}/bring-in`);
  });

  it("signs in with every call ended a minute before the page's time limit", async () => {
    loadGoogleApi.mockImplementationOnce(async () => async () => ({}));
    vi.mocked(steps.readPlan).mockImplementationOnce(async (_db, connect) => {
      await connect();
      return { ok: true, message: "Checked.", lines: [], counts: {}, problems: [], warnings: [] };
    });
    const before = Date.now();
    await readPlanAction(IDLE, form({ clientId, mode: "check" }));
    const [[src, limits]] = loadGoogleApi.mock.calls as [unknown, { until: Date }][];
    expect(src).toEqual({ db });
    const left = limits.until.getTime() - before;
    expect(left).toBeGreaterThanOrEqual((BRING_IN_MAX_DURATION_S - 60) * 1000);
    expect(left).toBeLessThan((BRING_IN_MAX_DURATION_S - 60) * 1000 + 5_000);
  });

  it("shows an expired Google connection as itself, and any other failure without the failed query", async () => {
    // Plan v1 read, so the history import gets as far as signing in.
    await db.insert(schema.planVersions).values({ clientId, version: 1, data: {} });
    loadGoogleApi.mockImplementationOnce(async () => {
      throw new GoogleTokenExpired("db");
    });
    expect(await importHistoryAction(IDLE, form({ clientId, mode: "check" }))).toEqual({
      status: "error",
      mode: "check",
      message: "The Google connection has expired or was removed. Reconnect Google on Settings.",
    });

    vi.mocked(steps.readPlan).mockImplementationOnce(async () => {
      throw Object.assign(new Error("Failed query: select * from clients\nparams: Sam Fiction"), { cause: { code: "57014" } });
    });
    const failed = await readPlanAction(IDLE, form({ clientId, mode: "save" }));
    expect(failed).toEqual({
      status: "error",
      mode: "save",
      message: expect.stringMatching(/^The step could not finish: a database query failed \(57014\); nothing more is shown/),
    });
    expect(failed.message).not.toContain("Sam");
  });
});

describe("the page's time limit", () => {
  it("is the number the actions count their deadline from", () => {
    const page = readFileSync(new URL("./clients/[id]/bring-in/page.tsx", import.meta.url), "utf8");
    expect(page.match(/^export const maxDuration = (\d+);$/m)?.[1]).toBe(String(BRING_IN_MAX_DURATION_S));
  });
});
