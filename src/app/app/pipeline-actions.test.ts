import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../db/schema";
import { applyMigrations } from "../../db/migrate-sql";
import { testPg } from "../../db/test-pg";

// Outside the demo, against an in-memory database: the checks the forms cannot be trusted to make.
let db: ReturnType<typeof drizzle<typeof schema>>;
const getDb = vi.fn(async () => db);
vi.mock("@/db/client", () => ({ getDb }));
const requireCoach = vi.fn(async () => {});
// What requireCoach throws for a signed-out request: Next's redirect error, which the actions' wrapper passes on.
const signedOut = () => Object.assign(new Error("signed out"), { digest: "NEXT_REDIRECT;replace;/sign-in;307;" });
vi.mock("@/lib/auth", () => ({ requireCoach }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
// The real unstable_rethrow, which the actions' wrapper (src/lib/log/safe-action.ts) calls.
vi.mock("next/navigation", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/navigation")>()), redirect: () => {} }));

const {
  convertApplicationAction,
  deleteApplicationAction,
  deleteClientAction,
  linkApplicationAction,
  markPaymentsSeenAction,
  reopenClientAction,
  saveApplicationNoteAction,
  setApplicationStatusAction,
  setClientStageAction,
  sweepLeftoversAction,
} = await import("./pipeline-actions");

function form(fields: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

beforeAll(async () => {
  const pg = testPg();
  await applyMigrations((s) => pg.exec(s));
  db = drizzle(pg, { schema });
});

beforeEach(() => {
  vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db"); // not the demo
});

const CLIENT = { clientId: "00000000-0000-4000-8000-000000000001" };

describe("pipeline actions refused before the database", () => {
  beforeEach(() => {
    getDb.mockClear();
    vi.stubEnv("DATABASE_URL", ""); // no database URL is what makes it the demo
  });
  afterEach(() => expect(getDb).not.toHaveBeenCalled());

  it("does nothing when asked to change an application's status", async () => {
    const id = "00000000-0000-4000-8000-000000000003";
    await expect(setApplicationStatusAction(form({ id, status: "reviewed" }))).resolves.toBeUndefined();
  });

  it("refuses to convert, link, decline or note an application, or change a client's stage", async () => {
    const id = "00000000-0000-4000-8000-000000000003";
    expect(await convertApplicationAction({ status: "idle" }, form({ id }))).toEqual({
      status: "error",
      message: "Applications cannot be converted in the shared demo.",
    });
    expect(await linkApplicationAction({ status: "idle" }, form({ id, ...CLIENT }))).toEqual({
      status: "error",
      message: "Applications cannot be linked in the shared demo.",
    });
    await expect(setApplicationStatusAction(form({ id, status: "declined" }))).resolves.toBeUndefined();
    expect(await saveApplicationNoteAction({ status: "idle" }, form({ id, note: "Fake note" }))).toEqual({
      status: "error",
      message: "Notes cannot be changed in the shared demo.",
    });
    expect(await setClientStageAction({ status: "idle" }, form({ ...CLIENT, stage: "paid" }))).toEqual({
      status: "error",
      message: "Stages cannot be changed in the shared demo.",
    });
    await expect(reopenClientAction(form(CLIENT))).resolves.toBeUndefined();
  });

  it("refuses to delete a person or an application", async () => {
    const refused = { status: "error", message: "Nobody can be deleted in the shared demo." };
    expect(await deleteClientAction({ status: "idle" }, form({ ...CLIENT, confirmName: "Avery Test" }))).toEqual(refused);
    expect(await deleteApplicationAction({ status: "idle" }, form({ id: "00000000-0000-4000-8000-000000000003", confirmName: "Avery Test" }))).toEqual(refused);
    expect(await sweepLeftoversAction()).toEqual({ status: "error", message: "Files cannot be removed in the shared demo." });
  });

  it("does nothing in the demo when the Pipeline page marks its payments seen", async () => {
    await expect(markPaymentsSeenAction("2026-11-15T03:00:00.000Z")).resolves.toBeUndefined();
  });

  it("stops every one at a refused sign-in", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
    const id = "00000000-0000-4000-8000-000000000003";
    const idle = { status: "idle" as const };
    for (const press of [
      () => setApplicationStatusAction(form({ id, status: "reviewed" })),
      () => convertApplicationAction(idle, form({ id })),
      () => linkApplicationAction(idle, form({ id, ...CLIENT })),
      () => saveApplicationNoteAction(idle, form({ id, note: "Fake note" })),
      () => setClientStageAction(idle, form({ ...CLIENT, stage: "paid" })),
      () => reopenClientAction(form(CLIENT)),
      () => markPaymentsSeenAction("2026-11-15T03:00:00.000Z"),
      () => deleteClientAction(idle, form({ ...CLIENT, confirmName: "Avery Test" })),
      () => deleteApplicationAction(idle, form({ id, confirmName: "Avery Test" })),
      () => sweepLeftoversAction(),
    ]) {
      requireCoach.mockRejectedValueOnce(signedOut());
      await expect(press()).rejects.toThrow("signed out");
    }
  });
});

describe("pipeline actions outside the demo", () => {
  it("reopens only an archived client", async () => {
    const [c] = await db.insert(schema.clients).values({ displayName: "Sam Test", timezone: "UTC", status: "active" }).returning();
    await reopenClientAction(form({ clientId: c.id }));
    expect((await db.select().from(schema.clients).where(eq(schema.clients.id, c.id)))[0].status).toBe("active");
    await db.update(schema.clients).set({ status: "archived" }).where(eq(schema.clients.id, c.id));
    await reopenClientAction(form({ clientId: c.id }));
    expect((await db.select().from(schema.clients).where(eq(schema.clients.id, c.id)))[0].status).toBe("approved");
  });

  it("reopens an archived client at paid while their plan still runs, else at approved", async () => {
    const day = 24 * 60 * 60 * 1000;
    const date = (offset: number) => new Date(Date.now() + offset * day).toISOString().slice(0, 10);
    const reopened = async (paidThrough: string, email: string | null = null) => {
      const [c] = await db.insert(schema.clients).values({ displayName: "Robin Test", timezone: "UTC", status: "archived", coachingEndedOn: date(-1), paidThrough, email }).returning();
      await db.insert(schema.payments).values({
        clientId: c.id,
        stripeObjectId: `obj_test_${c.id}`,
        kind: "upfront",
        amountCents: 40000,
        currency: "USD",
        paidAt: new Date(Date.now() - 60 * day),
        paidThrough,
      });
      await reopenClientAction(form({ clientId: c.id }));
      const [row] = await db.select().from(schema.clients).where(eq(schema.clients.id, c.id));
      expect(row.coachingEndedOn).toBeNull();
      return row.status;
    };
    expect(await reopened(date(30))).toBe("paid");
    expect(await reopened(date(-5))).toBe("approved");
    // Someone who signed up again while archived has a second client holding their spot; one person never takes two.
    const [again] = await db.insert(schema.clients).values({ displayName: "Robin Test", timezone: "UTC", status: "paid", email: "Robin@example.com" }).returning();
    expect(await reopened(date(30), "robin@example.com")).toBe("approved");
    await db.update(schema.clients).set({ status: "lapsed" }).where(eq(schema.clients.id, again.id));
    expect(await reopened(date(30), "robin@example.com")).toBe("paid");
  });

  it("says when Stripe still renews the plan of a client set to Lapsed or Archived", async () => {
    const save = (clientId: string, stage: string) => setClientStageAction({ status: "idle" }, form({ clientId, stage }));
    const warning = "Stripe still renews their plan and will charge them again: cancel it in Stripe. Billing on their page has the link.";
    const [c] = await db.insert(schema.clients).values({ displayName: "Kit Test", timezone: "UTC", status: "active" }).returning();
    expect(await save(c.id, "lapsed")).toEqual({ status: "saved", message: "Stage saved." });
    const plan = { clientId: c.id, stripeSubscriptionId: "sub_kit", amountCents: 15000, currency: "USD", paidAt: new Date(), paidThrough: "2027-01-14" };
    await db.insert(schema.payments).values({ ...plan, stripeObjectId: "in_kit", kind: "monthly" });
    expect(await save(c.id, "archived")).toEqual({ status: "saved", message: `Stage saved. ${warning}` });
    expect(await save(c.id, "archived")).toEqual({ status: "saved", message: `No changes to save. ${warning}` });
    expect(await save(c.id, "active")).toEqual({ status: "saved", message: "Stage saved." });
    // Set to cancel, it charges no more.
    await db.insert(schema.subscriptions).values({ stripeSubscriptionId: "sub_kit", clientId: c.id, status: "cancelling", eventAt: new Date() });
    expect(await save(c.id, "archived")).toEqual({ status: "saved", message: "Stage saved." });
  });

  it("ignores new and converted posted as an application's status", async () => {
    const [a] = await db
      .insert(schema.applications)
      .values({ name: "Avery Test", email: "avery@example.com", timezone: "UTC", goal: "Get stronger.", experience: "None.", trainingDays: 3, status: "reviewed" })
      .returning();
    for (const status of ["new", "converted"]) await setApplicationStatusAction(form({ id: a.id, status }));
    expect((await db.select().from(schema.applications).where(eq(schema.applications.id, a.id)))[0].status).toBe("reviewed");
  });

  it("deletes an application only with its name typed, and refuses a client's without it", async () => {
    const [a] = await db
      .insert(schema.applications)
      .values({ name: "Casey Test", email: "casey@example.com", timezone: "UTC", goal: "Get stronger.", experience: "None.", trainingDays: 3 })
      .returning();
    expect(await deleteApplicationAction({ status: "idle" }, form({ id: a.id, confirmName: "Casey" }))).toMatchObject({ status: "error" });
    expect(await deleteApplicationAction({ status: "idle" }, form({ id: a.id, confirmName: "casey test" }))).toEqual({ status: "saved", message: "Deleted." });
    expect(await db.select().from(schema.applications).where(eq(schema.applications.id, a.id))).toEqual([]);

    const [c] = await db.insert(schema.clients).values({ displayName: "Dana Test", timezone: "UTC", status: "active" }).returning();
    expect(await deleteClientAction({ status: "idle" }, form({ clientId: c.id, confirmName: "Someone Else" }))).toEqual({
      status: "error",
      message: "Type the person's name exactly as shown to confirm.",
    });
    expect(await db.select().from(schema.clients).where(eq(schema.clients.id, c.id))).toHaveLength(1);
  });
});
