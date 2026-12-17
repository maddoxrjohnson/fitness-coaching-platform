import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "@/db/schema";
import { applyMigrations } from "@/db/migrate-sql";
import { testPg } from "@/db/test-pg";
import type { Db } from "@/db/types";
import type { AlertEmail } from "@/lib/alerts/send";
import { getAlertsState, patchAlertsState } from "@/lib/alerts/state";
import { GoogleNotConnected } from "@/lib/sheets/google-api";

// The actions with a test database and a fake sender: no Google call is made.
const pg = testPg();
const db = drizzle(pg, { schema }) as unknown as Db;
vi.mock("@/db/client", () => ({ getDb: async () => db }));
vi.mock("@/lib/auth", () => ({ requireCoach: async () => {} }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
const sent: AlertEmail[] = [];
let failWith: Error | null = null;
vi.mock("@/lib/alerts/send", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/alerts/send")>()),
  googleAlertSender: () => async (email: AlertEmail) => {
    if (failWith) throw failWith;
    sent.push(email);
  },
}));

const { saveAlertsAction, sendTestAlertAction } = await import("./alert-actions");

function form(fields: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

beforeAll(async () => {
  await applyMigrations((s) => pg.exec(s));
});

beforeEach(async () => {
  vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
  vi.stubEnv("COACH_ONLY", "");
  vi.stubEnv("GOOGLE_STORE", "db");
  sent.length = 0;
  failWith = null;
  await db.delete(schema.coachSettings);
  await db.delete(schema.auditLog);
});

afterEach(() => vi.unstubAllEnvs());
afterAll(async () => {
  await pg.close();
});

describe("saveAlertsAction", () => {
  it("turns alerts off and on, with an audit row each time", async () => {
    expect(await saveAlertsAction({ status: "idle" }, form({}))).toEqual({ status: "saved", message: "Alerts are off. New items are recorded but not sent." });
    expect((await getAlertsState(db)).enabled).toBe(false);
    expect(await saveAlertsAction({ status: "idle" }, form({ enabled: "on" }))).toEqual({ status: "saved", message: "Alerts are on." });
    expect((await getAlertsState(db)).enabled).toBe(true);
    const rows = await db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "settings.alerts"));
    expect(rows.map((r) => [r.entity, r.meta])).toEqual([
      ["site", { enabled: false }],
      ["site", { enabled: true }],
    ]);
  });
});

describe("sendTestAlertAction", () => {
  it("sends the fixed test message and clears an earlier failure", async () => {
    await patchAlertsState(db, { lastError: { at: "2026-11-23T15:00:00.000Z", message: "Google needs reconnecting" } }, new Date());
    expect(await sendTestAlertAction()).toEqual({ status: "saved", message: "Test alert sent. Look for it in the coaching Gmail's inbox." });
    expect(sent.map((e) => e.subject)).toEqual(["777 coach: test alert"]);
    expect((await getAlertsState(db)).lastError).toBeNull();
    expect(await db.select().from(schema.coachAlertsSent)).toEqual([]);
  });

  it("says why a test send failed, in fixed words, and keeps the earlier failure", async () => {
    const earlier = { at: "2026-11-23T15:00:00.000Z", message: "Google needs reconnecting" };
    await patchAlertsState(db, { lastError: earlier }, new Date());
    failWith = new GoogleNotConnected();
    expect(await sendTestAlertAction()).toEqual({ status: "error", message: "The test alert could not be sent (Google needs reconnecting)." });
    expect((await getAlertsState(db)).lastError).toEqual(earlier);
  });
});
