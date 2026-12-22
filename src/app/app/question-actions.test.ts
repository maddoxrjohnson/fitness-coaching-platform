import { drizzle } from "drizzle-orm/pglite";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "@/db/schema";
import { applyMigrations } from "@/db/migrate-sql";
import { testPg } from "@/db/test-pg";

let db: ReturnType<typeof drizzle<typeof schema>>;
const getDb = vi.fn(async () => db);
vi.mock("@/db/client", () => ({ getDb: () => getDb() }));
const requireCoach = vi.fn(async () => {});
// What requireCoach throws for a signed-out request: Next's redirect error, which the actions' wrapper passes on.
const signedOut = () => Object.assign(new Error("signed out"), { digest: "NEXT_REDIRECT;replace;/sign-in;307;" });
vi.mock("@/lib/auth", () => ({ requireCoach: () => requireCoach() }));
const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: (...a: unknown[]) => revalidatePath(...a) }));

const { deleteQuestionAction, deleteQuestionsAction, deleteWaitlistEntriesAction, offerSpotAction, setQuestionAnsweredAction } = await import("./question-actions");

function form(fields: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

// A fictional asker.
async function question() {
  const [q] = await db.insert(schema.questions).values({ name: "Riley Test", email: "riley@example.com", body: "Do you coach beginners?" }).returning({ id: schema.questions.id });
  return q.id;
}

const answeredAt = async () => (await db.select({ at: schema.questions.answeredAt }).from(schema.questions)).map((q) => q.at);

beforeAll(async () => {
  const pg = testPg();
  await applyMigrations((s) => pg.exec(s));
  db = drizzle(pg, { schema });
});

beforeEach(async () => {
  vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db"); // not the demo
  getDb.mockClear();
  revalidatePath.mockClear();
  requireCoach.mockReset();
  requireCoach.mockResolvedValue(undefined);
  for (const t of [schema.questions, schema.checkouts, schema.auditLog]) await db.delete(t);
});

afterEach(() => vi.unstubAllEnvs());

describe("question actions", () => {
  it("refuse in the demo before the database", async () => {
    vi.stubEnv("DATABASE_URL", "");
    const id = "00000000-0000-4000-8000-000000000003";
    await expect(setQuestionAnsweredAction(form({ id, answered: "1" }))).resolves.toBeUndefined();
    expect(await deleteQuestionAction({ status: "idle" }, form({ id, confirmName: "Riley Test" }))).toEqual({
      status: "error",
      message: "Questions cannot be deleted in the shared demo.",
    });
    expect(getDb).not.toHaveBeenCalled();
  });

  it("stop at a refused sign-in, before the database", async () => {
    requireCoach.mockRejectedValueOnce(signedOut()).mockRejectedValueOnce(signedOut());
    await expect(setQuestionAnsweredAction(form({ id: "00000000-0000-4000-8000-000000000003", answered: "1" }))).rejects.toThrow("signed out");
    await expect(deleteQuestionAction({ status: "idle" }, form({ id: "00000000-0000-4000-8000-000000000003", confirmName: "x" }))).rejects.toThrow("signed out");
    expect(getDb).not.toHaveBeenCalled();
  });

  it("refuse a bad id or answered value before the database", async () => {
    await setQuestionAnsweredAction(form({ id: "not-an-id", answered: "1" }));
    await setQuestionAnsweredAction(form({ id: "00000000-0000-4000-8000-000000000003", answered: "yes" }));
    expect(await deleteQuestionAction({ status: "idle" }, form({ id: "x'; drop", confirmName: "x" }))).toEqual({ status: "error", message: "That question no longer exists." });
    expect(getDb).not.toHaveBeenCalled();
  });

  it("mark a question answered and back, refreshing the page and the nav count", async () => {
    const id = await question();
    await setQuestionAnsweredAction(form({ id, answered: "1" }));
    expect((await answeredAt())[0]).toBeInstanceOf(Date);
    expect(revalidatePath.mock.calls).toEqual([["/app/questions"], ["/app", "layout"]]);
    await setQuestionAnsweredAction(form({ id, answered: "0" }));
    expect(await answeredAt()).toEqual([null]);
  });

  it("delete a question only once the name is typed", async () => {
    const id = await question();
    expect(await deleteQuestionAction({ status: "idle" }, form({ id, confirmName: "Riley" }))).toEqual({
      status: "error",
      message: "Type the asker's name exactly as shown, or the word delete, to confirm.",
    });
    expect(await deleteQuestionAction({ status: "idle" }, form({ id, confirmName: "riley test" }))).toEqual({ status: "saved", message: "Deleted." });
    expect(await answeredAt()).toEqual([]);
    expect((await db.select({ action: schema.auditLog.action, meta: schema.auditLog.meta }).from(schema.auditLog))).toEqual([{ action: "question.delete", meta: null }]);
  });

  it("log a delete that fails by its code, with nothing of the asker, and answer in the action's own words", async () => {
    const id = await question();
    const bare = testPg(); // no migrations, so every query fails
    getDb.mockImplementationOnce(async () => drizzle(bare, { schema }));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await deleteQuestionAction({ status: "idle" }, form({ id, confirmName: "Riley Test" }))).toEqual({
      status: "error",
      message: "The question could not be deleted. Try again.",
    });
    expect(log.mock.calls).toEqual([["deleteQuestionAction failed", { error: expect.any(String), code: "42P01" }]]);
    log.mockRestore();
    await bare.close();
  });

  it("delete a question with the word delete, as its name may be one nobody can type", async () => {
    const id = await question();
    expect(await deleteQuestionAction({ status: "idle" }, form({ id, confirmName: " " }))).toMatchObject({ status: "error" });
    expect(await deleteQuestionAction({ status: "idle" }, form({ id, confirmName: "Delete" }))).toEqual({ status: "saved", message: "Deleted." });
    expect(await answeredAt()).toEqual([]);
  });

  it("delete several questions only once the word delete is typed, refreshing the page and the nav count", async () => {
    const several = (ids: string[], confirm: string) => {
      const f = form({ confirm });
      for (const id of ids) f.append("id", id);
      return deleteQuestionsAction({ status: "idle" }, f);
    };
    const ids = [await question(), await question(), await question()];
    vi.stubEnv("DATABASE_URL", "");
    expect(await several(ids, "delete")).toEqual({ status: "error", message: "Questions cannot be deleted in the shared demo." });
    vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
    requireCoach.mockRejectedValueOnce(signedOut());
    await expect(several(ids, "delete")).rejects.toThrow("signed out");
    expect(await several([ids[0], "x'; drop"], "delete")).toEqual({ status: "error", message: "Those questions no longer exist." });
    expect(getDb).not.toHaveBeenCalled();
    expect(await several(ids.slice(0, 2), "Riley Test")).toEqual({ status: "error", message: "Type the word delete to confirm." });
    expect(await several([], "delete")).toEqual({ status: "error", message: "Tick the questions to delete." });
    expect(await answeredAt()).toHaveLength(3);
    expect(revalidatePath).not.toHaveBeenCalled();
    expect(await several(ids.slice(0, 2), "delete")).toEqual({ status: "saved", message: "Deleted 2 questions." });
    expect(await several(ids.slice(1), "delete")).toEqual({ status: "saved", message: "Deleted 1 question." });
    expect(await answeredAt()).toEqual([]);
    expect(revalidatePath.mock.calls.slice(0, 2)).toEqual([["/app/questions"], ["/app", "layout"]]);
  });

  it("delete several waitlist entries once the word delete is typed, skipping one paying, with an audit row each", async () => {
    const several = (ids: string[], confirm: string) => {
      const f = form({ confirm });
      for (const id of ids) f.append("id", id);
      return deleteWaitlistEntriesAction({ status: "idle" }, f);
    };
    // Fictional waiters; the last is paying through an offer (its Stripe page made).
    const waiter = async (n: number, sessionId: string | null = null) => {
      const [r] = await db
        .insert(schema.checkouts)
        .values({ name: `Waiter ${n}`, email: `waiter${n}@example.com`, phone: "(555) 555-0100", timezone: "UTC", plan: "monthly", months: 1, amountCents: 20000, currency: "USD", status: "waitlist", intakeNeeded: true, waitlistedAt: new Date(), stripeSessionId: sessionId })
        .returning({ id: schema.checkouts.id });
      return r.id;
    };
    const ids = [await waiter(1), await waiter(2), await waiter(3, "cs_test_paying")];
    vi.stubEnv("DATABASE_URL", "");
    expect(await several(ids, "delete")).toEqual({ status: "error", message: "Waitlist entries cannot be deleted in the shared demo." });
    vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
    requireCoach.mockRejectedValueOnce(signedOut());
    await expect(several(ids, "delete")).rejects.toThrow("signed out");
    expect(await several([ids[0], "x'; drop"], "delete")).toEqual({ status: "error", message: "Those waitlist entries no longer exist." });
    expect(getDb).not.toHaveBeenCalled();
    expect(await several(ids, "Waiter 1")).toEqual({ status: "error", message: "Type the word delete to confirm." });
    const many = Array.from({ length: 51 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
    expect(await several(many, "delete")).toEqual({ status: "error", message: "Delete at most 50 waitlist entries at a time." });
    expect(await several([ids[2]], "delete")).toMatchObject({ status: "error", message: expect.stringMatching(/^They are paying right now/) });
    expect(revalidatePath).not.toHaveBeenCalled();
    expect(await several(ids, "delete")).toEqual({ status: "saved", message: "Deleted 2 waitlist entries. Skipped 1 paying right now." });
    expect(revalidatePath.mock.calls).toEqual([["/app/questions"], ["/app", "layout"], ["/"]]);
    expect(await db.select({ id: schema.checkouts.id }).from(schema.checkouts)).toEqual([{ id: ids[2] }]);
    const audit = await db.select({ action: schema.auditLog.action, entityId: schema.auditLog.entityId, meta: schema.auditLog.meta }).from(schema.auditLog);
    expect(audit.sort((a, b) => String(a.entityId).localeCompare(String(b.entityId)))).toEqual(
      ids.slice(0, 2).sort().map((entityId) => ({ action: "waitlist.delete", entityId, meta: null })),
    );
    expect(await several(ids.slice(0, 1), "delete")).toEqual({ status: "error", message: "Those waitlist entries no longer exist." });
    // The "Not finished" list's form names its own entries in the result.
    const unfinished = form({ confirm: "delete", list: "unfinished" });
    unfinished.append("id", await waiter(4));
    expect(await deleteWaitlistEntriesAction({ status: "idle" }, unfinished)).toEqual({ status: "saved", message: "Deleted 1 unfinished entry." });
    expect(await deleteWaitlistEntriesAction({ status: "idle" }, unfinished)).toEqual({ status: "error", message: "Those unfinished entries no longer exist." });
  });

  it("refuses to offer a spot in the demo, without the public site's address, or for a bad id", async () => {
    const id = "00000000-0000-4000-8000-000000000001";
    vi.stubEnv("DATABASE_URL", "");
    expect(await offerSpotAction(id)).toEqual({ status: "error", message: "Spots cannot be offered in the shared demo." });
    vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
    vi.stubEnv("SITE_URL", "http://site.example.com");
    expect(await offerSpotAction(id)).toEqual({ status: "error", message: "SITE_URL is not set to the public site's https address, so no link can be made." });
    vi.stubEnv("SITE_URL", "https://site.example.com");
    expect(await offerSpotAction("not-an-id")).toEqual({ status: "error", message: "That waitlist entry no longer exists." });
    requireCoach.mockRejectedValueOnce(signedOut());
    await expect(offerSpotAction(id)).rejects.toThrow("signed out");
    expect(getDb).not.toHaveBeenCalled();
  });
});
