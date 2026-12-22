import { drizzle } from "drizzle-orm/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "@/db/schema";
import { testPg } from "@/db/test-pg";
import { ACTION_FAILED } from "@/lib/log/safe-action";

// All data here is made up.

// Each refusal must come before any read or write, so the database stand-in fails the test if it is touched.
const getDb = vi.fn(async () => {
  throw new Error("the refusal should come before any database access");
});
vi.mock("@/db/client", () => ({ getDb }));
const requireCoach = vi.fn(async () => {});
// What requireCoach throws for a signed-out request: Next's redirect error, which the actions' wrapper passes on.
const signedOut = () => Object.assign(new Error("signed out"), { digest: "NEXT_REDIRECT;replace;/sign-in;307;" });
vi.mock("@/lib/auth", () => ({ requireCoach }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const { linkSheetAction, makeDraftAction, refreshTrackerAction, updateSheetAction } = await import("./sheet-actions");

function form(fields: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

const CLIENT = { clientId: "00000000-0000-4000-8000-000000000001" };

describe("sheet actions refused before the database", () => {
  beforeEach(() => {
    getDb.mockClear();
    vi.stubEnv("DATABASE_URL", ""); // no database URL is what makes it the demo
  });
  afterEach(() => {
    expect(getDb).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });

  it("refuses to link a sheet", async () => {
    expect(await linkSheetAction({ status: "idle" }, form({ ...CLIENT, sheetLink: "https://docs.google.com/spreadsheets/d/fakeSheetFileId_000000000000001/edit" }))).toEqual({
      status: "error",
      message: "Sheets cannot be linked in the shared demo.",
    });
  });

  it("refuses in the demo to make a draft, update a sheet or read a tracker", async () => {
    expect(await makeDraftAction({ status: "idle" }, form(CLIENT))).toEqual({ status: "error", message: "Draft sheets cannot be made in the demo." });
    expect(await updateSheetAction({ status: "idle" }, form(CLIENT))).toEqual({ status: "error", message: "Sheets cannot be updated in the demo." });
    expect(await refreshTrackerAction({ status: "idle" }, form(CLIENT))).toEqual({ status: "error", message: "The tracker cannot be read in the demo." });
  });

  it("stops every one at a refused sign-in", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
    for (const action of [makeDraftAction, updateSheetAction, refreshTrackerAction, linkSheetAction]) {
      requireCoach.mockRejectedValueOnce(signedOut());
      await expect(action({ status: "idle" }, form(CLIENT))).rejects.toThrow("signed out");
    }
  });
});

describe("the sheet buttons when a database query fails", () => {
  let pg: ReturnType<typeof testPg> | undefined;
  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await pg?.close();
    pg = undefined;
  });

  it("say so like any other action, never quoting the query or its values, and log it by code", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
    vi.stubEnv("GOOGLE_STORE", "db");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    pg = testPg(); // no migrations, so every query fails
    const db = drizzle(pg, { schema });
    for (let i = 0; i < 4; i++) getDb.mockImplementationOnce(async () => db as never);
    const failed = { status: "error", message: ACTION_FAILED };
    const link = { ...CLIENT, sheetLink: "https://docs.google.com/spreadsheets/d/fakeSheetFileId_000000000000001/edit" };
    expect(await makeDraftAction({ status: "idle" }, form(CLIENT))).toEqual(failed);
    expect(await updateSheetAction({ status: "idle" }, form(CLIENT))).toEqual(failed);
    expect(await refreshTrackerAction({ status: "idle" }, form(CLIENT))).toEqual(failed);
    expect(await linkSheetAction({ status: "idle" }, form(link))).toEqual(failed);
    expect(log.mock.calls.map(([line, fields]) => [line, (fields as { code?: string }).code])).toEqual(
      ["makeDraftAction", "updateSheetAction", "refreshTrackerAction", "linkSheetAction"].map((name) => [`${name} failed`, "42P01"]),
    );
  });
});
