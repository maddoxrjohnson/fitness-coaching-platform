import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../db/schema";
import { applyMigrations } from "../../db/migrate-sql";
import { testPg } from "../../db/test-pg";

// Outside the demo, against an in-memory database: the checks the forms cannot be trusted to make.
let db: ReturnType<typeof drizzle<typeof schema>>;
vi.mock("@/db/client", () => ({ getDb: async () => db }));
vi.mock("@/lib/auth", () => ({ requireCoach: async () => {} }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
// The real unstable_rethrow, which the actions' wrapper (src/lib/log/safe-action.ts) calls.
vi.mock("next/navigation", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/navigation")>()), redirect: () => {} }));

const { deleteApplicationAction, deleteClientAction, reopenClientAction, setApplicationStatusAction } = await import("./actions");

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

describe("pipeline actions outside the demo", () => {
  it("reopens only an archived client", async () => {
    const [c] = await db.insert(schema.clients).values({ displayName: "Sam Test", timezone: "UTC", status: "active" }).returning();
    await reopenClientAction(form({ clientId: c.id }));
    expect((await db.select().from(schema.clients).where(eq(schema.clients.id, c.id)))[0].status).toBe("active");
    await db.update(schema.clients).set({ status: "archived" }).where(eq(schema.clients.id, c.id));
    await reopenClientAction(form({ clientId: c.id }));
    expect((await db.select().from(schema.clients).where(eq(schema.clients.id, c.id)))[0].status).toBe("approved");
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
