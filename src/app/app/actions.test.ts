import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "@/db/schema";
import { applyMigrations } from "@/db/migrate-sql";
import { testPg } from "@/db/test-pg";
import { MASTER_STANDARD_TEXTS } from "@/lib/plan/standard-texts-master";

// Each refusal must come before any read or write, so the database stand-in fails the test if it is touched.
const getDb = vi.fn(async () => {
  throw new Error("the demo refusal should come before any database access");
});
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
  sweepLeftoversAction,
  linkApplicationAction,
  markIntakeReadAction,
  markReviewedAction,
  newIntakeLinkAction,
  moveCheckinAction,
  offerSpotAction,
  removeExceptionAction,
  reopenClientAction,
  saveApplicationNoteAction,
  savePlanAction,
  saveStandardTextDefaultsAction,
  saveWeekNotesAction,
  setApplicationStatusAction,
  setClientStageAction,
} = await import("./actions");
const { linkSheetAction, saveContactAction, saveImportSettingsAction, saveScheduleAction, saveShowDateAction, saveTemplateChoiceAction, saveWhatsappNameAction } = await import("./checkin-actions");
const { checkInboxNowAction } = await import("./inbox-actions");
const { saveAlertsAction, sendTestAlertAction } = await import("./alert-actions");

function form(fields: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

const CLIENT = { clientId: "00000000-0000-4000-8000-000000000001" };

beforeEach(() => {
  getDb.mockClear();
  vi.stubEnv("DATABASE_URL", ""); // no database URL is what makes it the demo
});

describe("demo refusals", () => {
  it("refuses to save a plan", async () => {
    expect(await savePlanAction({ status: "idle" }, form(CLIENT))).toEqual({
      status: "error",
      message: "Plans cannot be changed in the shared demo.",
    });
  });

  it("refuses to move a check-in day", async () => {
    const result = await moveCheckinAction({ status: "idle" }, form({ ...CLIENT, originalDate: "2026-10-26", newDate: "2026-10-27" }));
    expect(result).toEqual({ status: "error", message: "Check-in days cannot be changed in the shared demo." });
  });

  it("does nothing when asked to remove a moved day", async () => {
    await expect(removeExceptionAction(form({ ...CLIENT, exceptionId: "00000000-0000-4000-8000-000000000002" }))).resolves.toBeUndefined();
  });

  it("does nothing when asked to mark a client reviewed", async () => {
    await expect(markReviewedAction(form(CLIENT))).resolves.toBeUndefined();
  });

  it("refuses to change a WhatsApp name, a schedule or a template choice", async () => {
    expect(await saveWhatsappNameAction({ status: "idle" }, form({ ...CLIENT, whatsappName: "Sam" }))).toEqual({
      status: "error",
      message: "WhatsApp names cannot be changed in the shared demo.",
    });
    expect(await saveScheduleAction({ status: "idle" }, form(CLIENT))).toEqual({
      status: "error",
      message: "Schedules cannot be changed in the shared demo.",
    });
    expect(await saveTemplateChoiceAction({ status: "idle" }, form({ ...CLIENT, templateId: "" }))).toEqual({
      status: "error",
      message: "Templates cannot be changed in the shared demo.",
    });
  });

  it("refuses to change a week's phase and notes, or the show date", async () => {
    expect(await saveWeekNotesAction({ status: "idle" }, form({ ...CLIENT, week: "2", phase: "Cut", notes: "" }))).toEqual({
      status: "error",
      message: "Week notes cannot be changed in the shared demo.",
    });
    expect(await saveShowDateAction({ status: "idle" }, form({ ...CLIENT, showDate: "2027-05-02" }))).toEqual({
      status: "error",
      message: "Show dates cannot be changed in the shared demo.",
    });
  });

  it("refuses to change the contact details", async () => {
    expect(await saveContactAction({ status: "idle" }, form({ ...CLIENT, displayName: "Sam Lee", email: "sam@example.com", phone: "" }))).toEqual({
      status: "error",
      message: "Contact details cannot be changed in the shared demo.",
    });
  });

  it("refuses to link a sheet", async () => {
    expect(await linkSheetAction({ status: "idle" }, form({ ...CLIENT, sheetLink: "https://docs.google.com/spreadsheets/d/fakeSheetFileId_000000000000001/edit" }))).toEqual({
      status: "error",
      message: "Sheets cannot be linked in the shared demo.",
    });
  });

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

  it("refuses to make an intake link or mark an intake read", async () => {
    expect(await newIntakeLinkAction(CLIENT.clientId)).toEqual({ status: "error", message: "Intake links cannot be made in the shared demo." });
    expect(await markIntakeReadAction(CLIENT.clientId, "2026-11-15T03:00:00.000Z")).toEqual({
      status: "error",
      message: "Intakes cannot be marked read in the shared demo.",
    });
  });

  it("stops both intake actions at a refused sign-in, before the database", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
    vi.stubEnv("SITE_URL", "https://site.example.com");
    requireCoach.mockRejectedValueOnce(signedOut()).mockRejectedValueOnce(signedOut());
    await expect(newIntakeLinkAction(CLIENT.clientId)).rejects.toThrow("signed out");
    await expect(markIntakeReadAction(CLIENT.clientId, "2026-11-15T03:00:00.000Z")).rejects.toThrow("signed out");
  });

  it("makes no intake link without the public site's address, or for a bad client id", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
    const refused = { status: "error", message: "SITE_URL is not set to the public site's https address, so no link can be made." };
    for (const url of ["", "http://site.example.com", "not a url"]) {
      vi.stubEnv("SITE_URL", url);
      expect(await newIntakeLinkAction(CLIENT.clientId)).toEqual(refused);
    }
    vi.stubEnv("SITE_URL", "https://site.example.com");
    expect(await newIntakeLinkAction("not-an-id")).toEqual({ status: "error", message: "That client no longer exists." });
    expect(await markIntakeReadAction("not-an-id", "2026-11-15T03:00:00.000Z")).toEqual({ status: "error", message: "That client no longer exists." });
  });

  it("refuses to offer a spot in the demo, without the public site's address, or for a bad id", async () => {
    expect(await offerSpotAction(CLIENT.clientId)).toEqual({ status: "error", message: "Spots cannot be offered in the shared demo." });
    vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
    vi.stubEnv("SITE_URL", "http://site.example.com");
    expect(await offerSpotAction(CLIENT.clientId)).toEqual({ status: "error", message: "SITE_URL is not set to the public site's https address, so no link can be made." });
    vi.stubEnv("SITE_URL", "https://site.example.com");
    expect(await offerSpotAction("not-an-id")).toEqual({ status: "error", message: "That waitlist entry no longer exists." });
    requireCoach.mockRejectedValueOnce(signedOut());
    await expect(offerSpotAction(CLIENT.clientId)).rejects.toThrow("signed out");
    expect(getDb).not.toHaveBeenCalled();
  });

  it("refuses to change the standard-text defaults", async () => {
    expect(await saveStandardTextDefaultsAction({ status: "idle" }, form({ texts: JSON.stringify({ disclaimer: "Test" }) }))).toEqual({
      status: "error",
      message: "Standard texts cannot be changed in the shared demo.",
    });
  });

  it("refuses unreadable standard texts outside the demo before the database, rather than clearing every box", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
    const unreadable = { status: "error", message: "The form could not be read. Reload the page and try again." };
    const partial = { ...MASTER_STANDARD_TEXTS, noteLines: MASTER_STANDARD_TEXTS.noteLines.slice(0, 6) };
    const notText = { ...MASTER_STANDARD_TEXTS, trackerNotes: { ...MASTER_STANDARD_TEXTS.trackerNotes, log: 3 } };
    for (const texts of ["", "not json", "null", "[]", '"text"', "{}", '{"disclaimer":"Test"}', JSON.stringify(partial), JSON.stringify(notText)]) {
      expect(await saveStandardTextDefaultsAction({ status: "idle" }, form({ texts })), texts).toEqual(unreadable);
    }
    expect(await saveStandardTextDefaultsAction({ status: "idle" }, new FormData())).toEqual(unreadable);
  });

  it("stops the standard-text defaults at a refused sign-in, before anything else", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
    requireCoach.mockRejectedValueOnce(signedOut());
    await expect(saveStandardTextDefaultsAction({ status: "idle" }, form({ texts: JSON.stringify(MASTER_STANDARD_TEXTS) }))).rejects.toThrow("signed out");
  });

  it("reaches the database outside the demo", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
    // The failure is passed on as a plain error, logged by name only (src/lib/log/safe-action.ts).
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(markReviewedAction(form(CLIENT))).rejects.toThrow(/^markReviewedAction failed$/);
    expect(spy.mock.calls).toEqual([["markReviewedAction failed", { error: "Error" }]]);
    spy.mockRestore();
  });

  it("never touched the database in the demo cases", () => {
    expect(getDb).not.toHaveBeenCalled();
  });
});

describe("standard-text defaults action", () => {
  let pg: ReturnType<typeof testPg> | undefined;
  afterEach(async () => {
    await pg?.close();
    pg = undefined;
  });

  it("validates outside the demo and returns per-field errors, saving nothing; then saves a valid set", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
    pg = testPg();
    const p = pg;
    await applyMigrations((q) => p.exec(q));
    const db = drizzle(p, { schema });
    const texts = structuredClone(MASTER_STANDARD_TEXTS);
    texts.expectations[0] = "Test line one\nTest line two";
    texts.noteLines[0] = "x".repeat(151);
    getDb.mockImplementationOnce(async () => db as never);
    expect(await saveStandardTextDefaultsAction({ status: "idle" }, form({ texts: JSON.stringify(texts) }))).toEqual({
      status: "error",
      message: "Fix the highlighted fields.",
      errors: { "expectations.0": "Keep this on one line", "noteLines.0": "Keep it under 150 characters" },
    });
    expect(await db.select().from(schema.coachSettings)).toHaveLength(0);

    texts.expectations[0] = "Test one";
    texts.noteLines[0] = "Test note";
    getDb.mockImplementationOnce(async () => db as never);
    expect(await saveStandardTextDefaultsAction({ status: "idle" }, form({ texts: JSON.stringify(texts) }))).toEqual({
      status: "saved",
      message: "Saved. New plans start from these texts.",
    });
    const [row] = await db.select().from(schema.coachSettings);
    expect(row.value).toEqual(texts);
  });

  it("shows a failed save as a message, quoting none of the texts", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
    pg = testPg(); // no migrations, so coach_settings is missing
    const db = drizzle(pg, { schema });
    getDb.mockImplementationOnce(async () => db as never);
    expect(await saveStandardTextDefaultsAction({ status: "idle" }, form({ texts: JSON.stringify(MASTER_STANDARD_TEXTS) }))).toEqual({
      status: "error",
      message: "Could not save the standard texts. Nothing was saved; try again.",
      errors: {},
    });
  });
});

describe("moving a check-in day outside the demo", () => {
  const pg = testPg();
  const db = drizzle(pg, { schema });
  const MOVE = { originalDate: "2026-10-12", newDate: "2026-10-13" };
  beforeAll(async () => {
    await applyMigrations((q) => pg.exec(q));
  });
  afterAll(async () => {
    await pg.close();
  });

  // Monday check-ins (New York); what was sent on Tue 13 Oct is held as off-day until Monday 12 Oct moves onto it.
  const client = async (name: string) => {
    const [c] = await db.insert(schema.clients).values({ displayName: name, whatsappName: name, timezone: "America/New_York", startDate: "2026-10-05", status: "active" }).returning();
    await db.insert(schema.checkinSchedules).values({ clientId: c.id, effectiveFrom: "2026-10-01", days: [1], mainWeekday: 1 });
    return c.id;
  };
  const hold = (clientId: string, kind: "photo" | "questionnaire", iso: string, n: number) => {
    const sentAt = new Date(iso);
    return db.insert(schema.checkinMessages).values({ clientId, kind, sentAt, wallTime: iso, text: kind === "questionnaire" ? "Weight: 180 lb" : "", textAsOf: sentAt, fingerprint: `fp-${n}`, trayState: "held", placedBy: "import", trayReason: "off_day" });
  };
  const moveDay = async (clientId: string) => {
    vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
    getDb.mockImplementationOnce(async () => db as never);
    return moveCheckinAction({ status: "idle" }, form({ clientId, ...MOVE, deadlineHour: "" }));
  };
  const messagesOf = (clientId: string) => db.select().from(schema.checkinMessages).where(eq(schema.checkinMessages.clientId, clientId));

  it("places the new day's held items into a new check-in and says so", async () => {
    const id = await client("Riley Example");
    await hold(id, "photo", "2026-10-13T13:00:00Z", 1);
    await hold(id, "questionnaire", "2026-10-13T13:01:00Z", 2);
    expect(await moveDay(id)).toEqual({ status: "saved", message: "Check-in day moved. 2 held items from Tue, Oct 13 went into a new check-in, week 2." });
    expect((await messagesOf(id)).map((m) => m.trayState)).toEqual(["attached", "attached"]);
  });

  it("leaves them in the tray when the day already has a check-in", async () => {
    const id = await client("Sam Placeholder");
    const at = new Date("2026-10-13T12:00:00Z");
    await db.insert(schema.checkins).values({ clientId: id, source: "import", key: "coach-test", dueDate: "2026-10-13", receivedAt: at, firstAt: at, lastAt: at, week: 2, body: "" });
    await hold(id, "photo", "2026-10-13T13:00:00Z", 3);
    await hold(id, "photo", "2026-10-13T13:01:00Z", 4);
    expect(await moveDay(id)).toEqual({ status: "saved", message: "Check-in day moved. 2 held items from Tue, Oct 13 stay in the holding tray: attach them there." });
    expect((await messagesOf(id)).map((m) => [m.trayState, m.trayReason])).toEqual([["held", "off_day"], ["held", "off_day"]]);
  });

  it("just moves the day when nothing is held", async () => {
    const id = await client("Casey Example");
    expect(await moveDay(id)).toEqual({ status: "saved", message: "Check-in day moved." });
    expect(await db.select().from(schema.scheduleExceptions).where(eq(schema.scheduleExceptions.clientId, id))).toHaveLength(1);
  });
});

describe("Check inbox now refusals", () => {
  beforeEach(() => {
    getDb.mockClear();
    vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
    vi.stubEnv("COACH_ONLY", "");
    vi.stubEnv("GOOGLE_STORE", "db");
    vi.stubEnv("INBOX_ENABLED", "1");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("stops at a refused sign-in, before anything else", async () => {
    requireCoach.mockRejectedValueOnce(new Error("signed out"));
    await expect(checkInboxNowAction()).rejects.toThrow("signed out");
  });

  it("refuses in the demo, on a copy that keeps Google on disk, and with an unknown GOOGLE_STORE", async () => {
    vi.stubEnv("DATABASE_URL", "");
    expect(await checkInboxNowAction()).toEqual({ status: "error", message: "The demo has no check-in inbox to check." });
    vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
    for (const store of ["", "disk"]) {
      vi.stubEnv("GOOGLE_STORE", store);
      expect(await checkInboxNowAction()).toEqual({ status: "error", message: "This copy checks the inbox with the importer on this computer." });
    }
    vi.stubEnv("GOOGLE_STORE", "nope");
    expect(await checkInboxNowAction()).toEqual({ status: "error", message: 'GOOGLE_STORE must be "db", "disk" or unset.' });
  });

  it("refuses while the inbox is off, as on the dev copy, the coach-only copy included", async () => {
    const off = { status: "error", message: "The inbox is off on this copy." };
    for (const value of ["", "0", "true", " 1"]) {
      vi.stubEnv("INBOX_ENABLED", value);
      expect(await checkInboxNowAction(), value).toEqual(off);
    }
    vi.stubEnv("GOOGLE_STORE", "");
    vi.stubEnv("COACH_ONLY", "1");
    vi.stubEnv("INBOX_ENABLED", "");
    expect(await checkInboxNowAction()).toEqual(off);
  });

  it("never touched the database in these cases", () => {
    expect(getDb).not.toHaveBeenCalled();
  });
});

describe("alert action refusals", () => {
  beforeEach(() => {
    getDb.mockClear();
    vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
    vi.stubEnv("COACH_ONLY", "");
    vi.stubEnv("GOOGLE_STORE", "db");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("stops at a refused sign-in, before anything else", async () => {
    requireCoach.mockRejectedValueOnce(new Error("signed out"));
    await expect(saveAlertsAction({ status: "idle" }, form({ enabled: "on" }))).rejects.toThrow("signed out");
    requireCoach.mockRejectedValueOnce(new Error("signed out"));
    await expect(sendTestAlertAction()).rejects.toThrow("signed out");
  });

  it("refuses in the demo, on a copy that keeps Google on disk, and with an unknown GOOGLE_STORE", async () => {
    vi.stubEnv("DATABASE_URL", "");
    expect(await saveAlertsAction({ status: "idle" }, form({ enabled: "on" }))).toEqual({ status: "error", message: "Alerts cannot be changed in the shared demo." });
    expect(await sendTestAlertAction()).toEqual({ status: "error", message: "The demo has no Google account to send alerts from." });
    vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
    for (const store of ["", "disk"]) {
      vi.stubEnv("GOOGLE_STORE", store);
      expect(await saveAlertsAction({ status: "idle" }, form({}))).toEqual({ status: "error", message: "Alerts are sent only by the server's copy." });
      expect(await sendTestAlertAction()).toEqual({ status: "error", message: "Alerts are sent only by the server's copy." });
    }
    vi.stubEnv("GOOGLE_STORE", "nope");
    expect(await sendTestAlertAction()).toEqual({ status: "error", message: 'GOOGLE_STORE must be "db", "disk" or unset.' });
  });

  it("refuses an on/off value that is not the checkbox's", async () => {
    expect(await saveAlertsAction({ status: "idle" }, form({ enabled: "yes" }))).toEqual({ status: "error", message: "Tick or untick Email me alerts, then save." });
  });

  it("never touched the database in these cases", () => {
    expect(getDb).not.toHaveBeenCalled();
  });
});

describe("the plan editor's save during Bring in sheet", () => {
  let pg: ReturnType<typeof testPg> | undefined;
  afterEach(async () => {
    vi.unstubAllEnvs();
    await pg?.close();
    pg = undefined;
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
    expect(await savePlanAction({ status: "idle" }, form({ clientId: id }))).toEqual({ status: "error", message: "Finish Bring in sheet first: import the coaching history before changing the plan." });
    expect(await db.select().from(schema.planVersions)).toHaveLength(1);

    // Converted: the save goes on to validation (this empty form fails it), past the Bring in refusal.
    await db.update(schema.clients).set({ sheetPlanVersion: 1 });
    getDb.mockImplementationOnce(async () => db as never);
    expect(await savePlanAction({ status: "idle" }, form({ clientId: id }))).toMatchObject({ status: "error", message: "Fix the highlighted fields." });
  });
});

describe("the retry line after a save", () => {
  let pg: ReturnType<typeof testPg> | undefined;
  afterEach(async () => {
    vi.unstubAllEnvs();
    await pg?.close();
    pg = undefined;
  });

  it("gives the local command on a copy that keeps Google on disk, and points at Check inbox now where Google is kept in the database", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
    pg = testPg();
    const p = pg;
    await applyMigrations((q) => p.exec(q));
    const db = drizzle(p, { schema });
    const settings = form({ phoneTimeZone: "America/New_York", dateOrder: "MDY", coachNames: "Coach Demo" });

    vi.stubEnv("GOOGLE_STORE", "");
    getDb.mockImplementationOnce(async () => db as never);
    const pc = await saveImportSettingsAction({ status: "idle" }, settings);
    expect(pc).toMatchObject({ status: "saved", message: expect.stringMatching(/^Saved\. .*to try now, run:$/) });
    expect(pc.command).toMatch(/--once --retry-now$/);

    vi.stubEnv("GOOGLE_STORE", "db");
    getDb.mockImplementationOnce(async () => db as never);
    expect(await saveImportSettingsAction({ status: "idle" }, settings)).toEqual({
      status: "saved",
      message: "Saved. Exports that did not import are tried again automatically within a few hours; to try now, use Check inbox now on Settings.",
    });
  });
});
