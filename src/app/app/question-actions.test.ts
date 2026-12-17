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

const { deleteQuestionAction, setQuestionAnsweredAction } = await import("./question-actions");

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
  for (const t of [schema.questions, schema.auditLog]) await db.delete(t);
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
      message: "Type the asker's name exactly as shown to confirm.",
    });
    expect(await deleteQuestionAction({ status: "idle" }, form({ id, confirmName: "riley test" }))).toEqual({ status: "saved", message: "Deleted." });
    expect(await answeredAt()).toEqual([]);
    expect((await db.select({ action: schema.auditLog.action, meta: schema.auditLog.meta }).from(schema.auditLog))).toEqual([{ action: "question.delete", meta: null }]);
  });
});
