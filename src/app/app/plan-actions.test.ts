import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as schema from "@/db/schema";
import { applyMigrations } from "@/db/migrate-sql";
import { testPg } from "@/db/test-pg";
import { flattenValues, toStrings } from "@/lib/plan/form";
import { planStamp } from "@/lib/plan/save";
import { emptyPlan } from "@/lib/plan/types";
import { planWithWater } from "@/lib/sheets/coaching-history";

// A refusal must come before any read or write, so the database stand-in fails the test if it is touched.
const getDb = vi.fn(async () => {
  throw new Error("the refusal should come before any database access");
});
vi.mock("@/db/client", () => ({ getDb }));
const requireCoach = vi.fn(async () => {});
// What requireCoach throws for a signed-out request: Next's redirect error, which the action's wrapper passes on.
const signedOut = () => Object.assign(new Error("signed out"), { digest: "NEXT_REDIRECT;replace;/sign-in;307;" });
vi.mock("@/lib/auth", () => ({ requireCoach }));
const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath }));

const { savePlanAction } = await import("./plan-actions");
const { PLAN_FORM_OLD, PLAN_MOVED } = await import("@/lib/plan/form-state");

function form(fields: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

const CLIENT = { clientId: "00000000-0000-4000-8000-000000000001" };

describe("saving a plan, refused before the database", () => {
  afterEach(() => {
    expect(getDb).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });

  it("refuses in the demo", async () => {
    vi.stubEnv("DATABASE_URL", ""); // no database URL is what makes it the demo
    expect(await savePlanAction({ status: "idle" }, form(CLIENT))).toEqual({
      status: "error",
      message: "Plans cannot be changed in the shared demo.",
    });
  });

  it("asks for a reload when the form does not say which plan it started from", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
    expect(await savePlanAction({ status: "idle" }, form(CLIENT))).toEqual({ status: "error", message: PLAN_FORM_OLD });
    expect(await savePlanAction({ status: "idle" }, form({ ...CLIENT, base: "" }))).toEqual({ status: "error", message: PLAN_FORM_OLD });
  });

  it("stops at a refused sign-in", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
    requireCoach.mockRejectedValueOnce(signedOut());
    await expect(savePlanAction({ status: "idle" }, form(CLIENT))).rejects.toThrow("signed out");
  });
});

describe("the plan editor's save", () => {
  let pg: ReturnType<typeof testPg> | undefined;
  afterEach(async () => {
    vi.unstubAllEnvs();
    await pg?.close();
    pg = undefined;
  });

  it("says what it saved, and refuses a page that started from another plan than the saved one", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
    pg = testPg();
    const p = pg;
    await applyMigrations((q) => p.exec(q));
    const db = drizzle(p, { schema });
    const [{ id }] = await db.insert(schema.clients).values({ displayName: "Sam Fiction", timezone: "America/New_York" }).returning({ id: schema.clients.id });
    const fields = Object.fromEntries(flattenValues(toStrings(emptyPlan()) as never));
    const versions = () => db.select().from(schema.planVersions).orderBy(schema.planVersions.version);
    /** The stamp a page opened now would hold. */
    const stamp = async () => planStamp((await versions()).at(-1));
    const save = async (base: string, more: Record<string, string> = {}) => {
      getDb.mockImplementationOnce(async () => db as never);
      revalidatePath.mockClear();
      return savePlanAction({ status: "idle" }, form({ ...fields, ...more, clientId: id, base }));
    };
    const none = await stamp();
    expect(await save(none)).toEqual({ status: "saved", message: "Saved as version 1." });
    const first = await stamp();
    expect(await save(first)).toEqual({ status: "saved", message: "No changes to save." });
    expect(await save(first, { "cardio.stepGoal": "8000" })).toEqual({ status: "saved", message: "Saved as version 2. 1 change recorded." });

    // A page still holding version 1, or none: nothing is saved, and the page is refreshed with version 2.
    for (const old of [first, none]) {
      expect(await save(old, { "cardio.notes": "Test notes" })).toEqual({ status: "error", message: PLAN_MOVED });
      expect(revalidatePath.mock.calls).toEqual([[`/app/clients/${id}/plan`]]);
    }
    expect(await versions()).toHaveLength(2);
    // It holds what version 2 does already: nothing to warn about.
    expect(await save(first, { "cardio.stepGoal": "8000" })).toEqual({ status: "saved", message: "No changes to save." });
    // Saved again, now over version 2.
    expect(await save(await stamp(), { "cardio.notes": "Test notes" })).toMatchObject({ status: "saved", message: "Saved as version 3. 2 changes recorded." });

    // The coaching history import fills in water targets without a new version number: the page has not seen those either.
    const third = await stamp();
    const saved = (await versions()).at(-1)!;
    await db.update(schema.planVersions).set({ data: planWithWater(saved.data, [4, 5, 6]) }).where(eq(schema.planVersions.id, saved.id));
    expect(await save(third, { "cardio.notes": "Other notes" })).toEqual({ status: "error", message: PLAN_MOVED });
    expect(await versions()).toHaveLength(3);
  });

  it("refuses a new version between the plan read and the history import, and saves once the sheet is converted", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
    pg = testPg();
    const p = pg;
    await applyMigrations((q) => p.exec(q));
    const db = drizzle(p, { schema });
    const [{ id }] = await db.insert(schema.clients).values({ displayName: "Sam Fiction", timezone: "America/New_York", sheetFileId: "client-file-1" }).returning({ id: schema.clients.id });
    await db.insert(schema.planVersions).values({ clientId: id, version: 1, data: {} });

    getDb.mockImplementationOnce(async () => db as never);
    expect(await savePlanAction({ status: "idle" }, form({ clientId: id, base: "1-test" }))).toEqual({ status: "error", message: "Finish Bring in sheet first: import the coaching history before changing the plan." });
    expect(await db.select().from(schema.planVersions)).toHaveLength(1);

    // Converted: the save goes on to validation (this empty form fails it), past the Bring in refusal.
    await db.update(schema.clients).set({ sheetPlanVersion: 1 });
    getDb.mockImplementationOnce(async () => db as never);
    expect(await savePlanAction({ status: "idle" }, form({ clientId: id, base: "1-test" }))).toMatchObject({ status: "error", message: "Fix the highlighted fields." });
  });
});
