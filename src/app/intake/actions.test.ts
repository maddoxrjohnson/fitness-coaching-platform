import { drizzle } from "drizzle-orm/pglite";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../db/schema";
import { applyMigrations } from "../../db/migrate-sql";
import { testPg } from "../../db/test-pg";
import { newIntakeToken } from "../../lib/intake/token";
import { WAIVER } from "../../lib/intake/waiver";
import { intakeFormData } from "../../lib/intake/form-data";
import { INTAKE_FORM_VERSION } from "../../lib/intake/questions";

let db: ReturnType<typeof drizzle<typeof schema>>;
const getDb = vi.fn(async () => db);
vi.mock("@/db/client", () => ({ getDb }));

// Work left for after the response (reportSiteFailure), run by `reported`.
const afterQueue: (() => unknown)[] = [];
vi.mock("next/server", () => ({ after: (fn: () => unknown) => void afterQueue.push(fn) }));
/** Runs what was left for after the response, then the site failures on record. */
async function reported() {
  for (const fn of afterQueue.splice(0)) await fn();
  return (await db.select().from(schema.auditLog)).filter((a) => a.action === "site.failed").map((a) => a.meta);
}

const { submitIntakeAction } = await import("./actions");
const { FORM_CHANGED } = await import("@/lib/intake/form-data");

// A fictional payer's answers.
function form(token: string, over: Record<string, string | string[]> = {}): FormData {
  const f = new FormData();
  const fields = { t: token, goal: "Build muscle", "birthDate-month": "3", "birthDate-day": "14", "birthDate-year": "2001", height: "5 ft 10", weight: "185 lb", health: "None", checkinDay: "2", call: "no", agree: "on", signedName: "Avery Test", waiverVersion: "1", waiverSha256: WAIVER.sha256, formVersion: String(INTAKE_FORM_VERSION), ...over };
  for (const [k, v] of Object.entries(fields)) for (const one of Array.isArray(v) ? v : [v]) f.append(k, one);
  return f;
}

async function pendingCheckout(): Promise<string> {
  const { token, hash } = newIntakeToken();
  await db.insert(schema.checkouts).values({
    name: "Avery Test",
    email: "avery@example.com",
    phone: "(555) 555-0100",
    timezone: "America/Chicago",
    plan: "monthly",
    months: 1,
    amountCents: 15000,
    currency: "USD",
    status: "pending",
    intakeTokenHash: hash,
  });
  return token;
}

beforeAll(async () => {
  const pg = testPg();
  await applyMigrations((s) => pg.exec(s));
  db = drizzle(pg, { schema });
});

beforeEach(async () => {
  afterQueue.length = 0;
  await db.delete(schema.stripeEvents);
  await db.delete(schema.auditLog);
  vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db"); // not the demo
  getDb.mockClear();
  await db.delete(schema.checkouts);
});

describe("submitIntakeAction", () => {
  it("saves the answers, checkboxes included", async () => {
    const token = await pendingCheckout();
    expect(await submitIntakeAction({ status: "idle" }, form(token, { restDays: ["0", "6"] }))).toEqual({ status: "sent" });
    const [row] = await db.select().from(schema.intakes);
    expect(row).toMatchObject({ checkinWeekday: 2, signedName: "Avery Test", answers: expect.objectContaining({ restDays: ["6", "0"], goal: "Build muscle" }) });
  });

  it("accepts the form exactly as the page's form builds it, waiver version and hash included", async () => {
    const token = await pendingCheckout();
    const values = { goal: "Build muscle", "birthDate-month": "3", "birthDate-day": "14", "birthDate-year": "2001", height: "5 ft 10", weight: "185 lb", health: "None", checkinDay: "2", call: "no", restDays: ["0"] };
    const data = intakeFormData({ token, values, agree: true, signedName: "Avery Test", waiverVersion: String(WAIVER.version), waiverSha256: WAIVER.sha256 });
    expect(await submitIntakeAction({ status: "idle" }, data)).toEqual({ status: "sent" });
    const [row] = await db.select().from(schema.intakes);
    expect(row).toMatchObject({ waiverVersion: WAIVER.version, waiverSha256: WAIVER.sha256, answers: expect.objectContaining({ restDays: ["0"], birthDate: "2001-03-14" }) });
  });

  it("never sends a question the page did not ask: the call's times after a no", () => {
    const base = { token: "t", agree: true, signedName: "Avery Test", waiverVersion: "1", waiverSha256: WAIVER.sha256 };
    expect(intakeFormData({ ...base, values: { call: "no", callTimes: "Mornings" } }).has("callTimes")).toBe(false);
    expect(intakeFormData({ ...base, values: { call: "yes", callTimes: "Mornings" } }).get("callTimes")).toBe("Mornings");
  });

  it("asks a page from before the questions changed to reload, without saving: one that sends no version, or another", async () => {
    const token = await pendingCheckout();
    // As a version 1 page sends it: its questions only, and no form version.
    const v1 = form(token);
    for (const name of ["formVersion", "birthDate-month", "birthDate-day", "birthDate-year"]) v1.delete(name);
    expect(await submitIntakeAction({ status: "idle" }, v1)).toEqual({ status: "error", message: FORM_CHANGED, errors: {} });
    expect(await submitIntakeAction({ status: "idle" }, form(token, { formVersion: String(INTAKE_FORM_VERSION - 1) }))).toEqual({ status: "error", message: FORM_CHANGED, errors: {} });
    expect(await submitIntakeAction({ status: "idle" }, form(token, { formVersion: "x" }))).toEqual({ status: "error", message: FORM_CHANGED, errors: {} });
    expect(await db.select().from(schema.intakes)).toHaveLength(0);
    expect(await submitIntakeAction({ status: "idle" }, form(token))).toEqual({ status: "sent" });
  });

  it("returns field errors without saving", async () => {
    const token = await pendingCheckout();
    const r = await submitIntakeAction({ status: "idle" }, form(token, { agree: "", weight: "" }));
    expect(r).toEqual({ status: "error", message: expect.any(String), errors: { agree: expect.any(String), weight: expect.any(String) } });
    expect(await db.select().from(schema.intakes)).toHaveLength(0);
  });

  it("says the answers could not be saved when the database fails, and reports it without anything typed", async () => {
    const token = await pendingCheckout();
    getDb.mockRejectedValueOnce(Object.assign(new Error("insert failed for Avery Test"), { name: "PostgresError", code: "42501" }));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await submitIntakeAction({ status: "idle" }, form(token))).toMatchObject({ status: "error", message: expect.stringMatching(/^Your answers could not be saved/) });
    log.mockRestore();
    expect(await reported()).toEqual([{ what: "intake", error: "PostgresError", code: "42501" }]);
  });

  it("says why a link no longer takes the form", async () => {
    expect(await submitIntakeAction({ status: "idle" }, form(newIntakeToken().token))).toEqual({ status: "closed", state: "invalid" });
    const token = await pendingCheckout();
    await submitIntakeAction({ status: "idle" }, form(token));
    expect(await submitIntakeAction({ status: "idle" }, form(token))).toEqual({ status: "closed", state: "submitted" });
  });

  it("asks for the waiver to be read again when its version changed", async () => {
    const token = await pendingCheckout();
    for (const over of [{ waiverVersion: "0" }, { waiverSha256: "0".repeat(64) }] as Record<string, string>[]) {
      expect(await submitIntakeAction({ status: "idle" }, form(token, over)), JSON.stringify(over)).toEqual({
        status: "error",
        message: expect.stringContaining("The waiver changed, please read it again"),
        errors: {},
      });
    }
    expect(await db.select().from(schema.intakes)).toHaveLength(0);
  });

  it("refuses on the coach-only copy before any database work, even posted to an open path", async () => {
    const token = await pendingCheckout();
    vi.stubEnv("COACH_ONLY", "1");
    try {
      expect(await submitIntakeAction({ status: "idle" }, form(token))).toEqual({ status: "error", message: expect.stringMatching(/not available/), errors: {} });
      expect(await db.select().from(schema.intakes)).toHaveLength(0);
    } finally {
      vi.stubEnv("COACH_ONLY", "");
    }
  });

  it("refuses in demo mode before any token lookup or database work", async () => {
    const token = await pendingCheckout();
    vi.stubEnv("DATABASE_URL", "");
    try {
      expect(await submitIntakeAction({ status: "idle" }, form(token))).toEqual({ status: "error", message: expect.stringMatching(/^Demo only/), errors: {} });
      expect(getDb).not.toHaveBeenCalled();
      expect(await db.select().from(schema.intakes)).toHaveLength(0);
    } finally {
      vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
    }
  });
});
