import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { and, asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigrations } from "../../db/migrate-sql";
import * as schema from "../../db/schema";
import { testPg } from "../../db/test-pg";
import { openDiskPhotoStore } from "../photos/disk-store";
import type { PhotoStore } from "../photos/store";
import { removeException, setException } from "./exceptions";
import { importExport } from "./import";
import { setImportSettings } from "./import-settings";
import type { QuestionField } from "./questionnaire";
import { assignTemplate, saveTemplate } from "./questionnaire-store";
import { attachHeld, dismissHeld, listTray, placeMovedDay, returnToTray } from "./tray";
import { type ExportLine, makeExportZip } from "./zip-test-helpers";

// Fake exports only: fictional names, flat-colour images made with sharp.
const COACH = "Coach Demo";
const MOVE = { originalDate: "2026-10-12", newDate: "2026-10-13" };
const field = (key: string, question: string, type: QuestionField["type"]): QuestionField => ({ key, question, type, optional: false, min: null, max: null, units: type === "number" ? ["lb"] : [] });

describe("placing a moved day's held messages", () => {
  const pg = testPg();
  const db = drizzle(pg, { schema });
  let base = "";
  let store: PhotoStore;
  let run = 0;
  let templateId = "";
  const now = new Date("2026-10-20T12:00:00Z");

  // Monday check-ins from Mon 5 Oct; 13 Oct is a Tuesday, so the importer holds what is sent then.
  const add = async (name: string) => {
    const [c] = await db.insert(schema.clients).values({ displayName: name, whatsappName: name, timezone: "America/New_York", startDate: "2026-10-05", status: "active" }).returning();
    await db.insert(schema.checkinSchedules).values({ clientId: c.id, effectiveFrom: "2026-10-01", days: [1], mainWeekday: 1 });
    await assignTemplate(db, c.id, templateId);
    return c.id;
  };
  const img = (i: number) => sharp({ create: { width: 40, height: 60, channels: 3, background: { r: i * 30, g: 90, b: 200 } } }).jpeg().toBuffer();
  const importFor = async (sender: string, lines: Omit<ExportLine, "sender">[]) => {
    const result = await importExport(db, store, makeExportZip(lines.map((l) => ({ ...l, sender })), ++run), { source: `run-${run}`, now });
    expect(result.status).toBe("imported");
  };
  const checkinsOf = (clientId: string) => db.select().from(schema.checkins).where(eq(schema.checkins.clientId, clientId)).orderBy(asc(schema.checkins.receivedAt));
  const messagesOf = (checkinId: string) => db.select().from(schema.checkinMessages).where(eq(schema.checkinMessages.checkinId, checkinId)).orderBy(asc(schema.checkinMessages.position));
  const move = (clientId: string, originalDate: string, newDate: string) => setException(db, clientId, { originalDate, newDate, deadlineHour: null });
  // Left held, the tray no longer calls it off-day, though the stored reason stays off_day.
  const expectNowDue = async (clientId: string) => {
    const held = (await listTray(db, clientId)).held;
    expect(held.map((m) => m.reason)).toEqual(["now_due"]);
    const [stored] = await db.select().from(schema.checkinMessages).where(eq(schema.checkinMessages.id, held[0].id));
    expect(stored.trayReason).toBe("off_day");
  };

  beforeAll(async () => {
    await applyMigrations((s) => pg.exec(s));
    base = await mkdtemp(path.join(tmpdir(), "tray-moved-day-test-"));
    store = await openDiskPhotoStore(path.join(base, "photos"));
    await setImportSettings(db, { phoneTimeZone: "America/New_York", dateOrder: "MDY", coachNames: [COACH] });
    const template = await saveTemplate(db, null, { name: "Weekly", fields: [field("w", "Weight", "number"), field("n", "Notes", "text")] });
    if (!template.ok) throw new Error(template.message);
    templateId = template.templateId;
  });

  afterAll(async () => {
    await rm(base, { recursive: true, force: true });
  });

  it("puts the new day's held photos and questionnaire into a new check-in, numbered by week", async () => {
    const id = await add("Riley Example");
    await importFor("Riley Example", [
      { date: "10/5/26", time: "9:00:00 AM", photo: await img(0) },
      { date: "10/13/26", time: "9:00:00 AM", photo: await img(1) },
      { date: "10/13/26", time: "9:00:30 AM", photo: await img(2) },
      { date: "10/13/26", time: "9:01:00 AM", body: "Weight: 181 lb\nNotes: a day late" },
      { date: "10/14/26", time: "9:00:00 AM", photo: await img(3) }, // Wednesday: not the moved day
    ]);
    expect((await listTray(db, id)).held).toHaveLength(4);

    await move(id, "2026-10-12", "2026-10-13");
    expect(await placeMovedDay(db, id, MOVE)).toEqual({ placed: 3, week: 2, left: 0 });

    const made = (await checkinsOf(id)).find((c) => c.dueDate === "2026-10-13")!;
    expect(made.week).toBe(2);
    expect(made.key).toBe((await messagesOf(made.id))[0].fingerprint);
    expect(made.receivedAt.toISOString()).toBe("2026-10-13T13:00:00.000Z");
    const msgs = await messagesOf(made.id);
    expect(msgs.map((m) => [m.kind, m.trayState, m.placedBy, m.position])).toEqual([
      ["photo", "attached", "import", 1],
      ["photo", "attached", "import", 2],
      ["questionnaire", "attached", "import", 3],
    ]);
    expect(msgs.filter((m) => m.kind === "photo").map((m) => m.pose)).toEqual([1, 2]);
    // Wednesday's photo stays held.
    const left = (await listTray(db, id)).held;
    expect(left).toHaveLength(1);
    expect(left[0].sentAt.toISOString()).toBe("2026-10-14T13:00:00.000Z");

    // Nothing left to place, and a re-import of the same export brings nothing back.
    expect(await placeMovedDay(db, id, MOVE)).toEqual({ placed: 0, week: null, left: 0 });
    run -= 1;
    await importFor("Riley Example", [
      { date: "10/5/26", time: "9:00:00 AM", photo: await img(0) },
      { date: "10/13/26", time: "9:00:00 AM", photo: await img(1) },
      { date: "10/13/26", time: "9:00:30 AM", photo: await img(2) },
      { date: "10/13/26", time: "9:01:00 AM", body: "Weight: 181 lb\nNotes: a day late" },
      { date: "10/14/26", time: "9:00:00 AM", photo: await img(3) },
    ]);
    expect((await checkinsOf(id)).map((c) => c.dueDate)).toEqual(["2026-10-05", "2026-10-13"]);
    expect(await messagesOf(made.id)).toHaveLength(3);
    expect((await listTray(db, id)).held).toHaveLength(1);
  });

  it("places nothing when the day has no held photo, and relabels the questionnaire", async () => {
    const id = await add("Alex Sample");
    await importFor("Alex Sample", [
      { date: "10/5/26", time: "9:00:00 AM", photo: await img(4) },
      { date: "10/13/26", time: "9:01:00 AM", body: "Weight: 175 lb\nNotes: photos tomorrow" },
    ]);
    await move(id, "2026-10-12", "2026-10-13");
    expect(await placeMovedDay(db, id, MOVE)).toEqual({ placed: 0, week: null, left: 1 });
    const held = (await listTray(db, id)).held;
    expect(held.map((m) => m.reason)).toEqual(["questionnaire_without_photos"]);
    expect(await checkinsOf(id)).toHaveLength(1);
  });

  it("leaves them held when the day already has a check-in", async () => {
    const id = await add("Sam Placeholder");
    await importFor("Sam Placeholder", [
      { date: "10/13/26", time: "9:00:00 AM", photo: await img(5) },
      { date: "10/13/26", time: "6:00:00 PM", photo: await img(6) },
    ]);
    const [first] = (await listTray(db, id)).held;
    expect((await attachHeld(db, { clientId: id, messageIds: [first.id], target: "new" })).ok).toBe(true);

    await move(id, "2026-10-12", "2026-10-13");
    expect(await placeMovedDay(db, id, MOVE)).toEqual({ placed: 0, week: null, left: 1 });
    expect(await checkinsOf(id)).toHaveLength(1);
    await expectNowDue(id);
  });

  it("leaves messages the coach took out or dismissed, and other clients' messages", async () => {
    const id = await add("Jordan Sample");
    const other = await add("Casey Example");
    await importFor("Jordan Sample", [
      { date: "10/13/26", time: "9:00:00 AM", photo: await img(7) },
      { date: "10/13/26", time: "9:00:30 AM", photo: await img(8) },
    ]);
    await importFor("Casey Example", [{ date: "10/13/26", time: "9:00:00 AM", photo: await img(9) }]);
    const [a, b] = (await listTray(db, id)).held;
    // One dismissed; the other attached by hand and taken out again, so the coach placed it.
    expect((await dismissHeld(db, { clientId: id, messageIds: [a.id] })).ok).toBe(true);
    expect((await attachHeld(db, { clientId: id, messageIds: [b.id], target: "new" })).ok).toBe(true);
    expect((await returnToTray(db, { clientId: id, messageId: b.id })).ok).toBe(true);
    expect(await checkinsOf(id)).toHaveLength(0);

    await move(id, "2026-10-12", "2026-10-13");
    expect(await placeMovedDay(db, id, MOVE)).toEqual({ placed: 0, week: null, left: 0 });
    const tray = await listTray(db, id);
    expect(tray.held.map((m) => m.id)).toEqual([b.id]);
    expect(tray.dismissed.map((m) => m.id)).toEqual([a.id]);
    const others = await db.select().from(schema.checkinMessages).where(and(eq(schema.checkinMessages.clientId, other), eq(schema.checkinMessages.trayState, "held")));
    expect(others).toHaveLength(1);
  });

  it("takes the first photo's time, and a later export's photo and questionnaire join the same check-in", async () => {
    const id = await add("Taylor Example");
    const early = [
      { date: "10/13/26", time: "11:00:00 AM", body: "Weight: 170 lb\nNotes: form first" },
      { date: "10/13/26", time: "1:00:00 PM", photo: await img(10) },
      { date: "10/13/26", time: "1:00:30 PM", photo: await img(11) },
    ];
    await importFor("Taylor Example", early);
    await move(id, "2026-10-12", "2026-10-13");
    expect(await placeMovedDay(db, id, MOVE)).toEqual({ placed: 3, week: 2, left: 0 });
    const [made] = await checkinsOf(id);
    // The photos' time (13:00 New York), not the questionnaire's, as the importer dates a check-in.
    expect(made.receivedAt.toISOString()).toBe("2026-10-13T17:00:00.000Z");

    await importFor("Taylor Example", [
      ...early,
      { date: "10/13/26", time: "1:10:00 PM", photo: await img(12) },
      { date: "10/13/26", time: "1:15:00 PM", body: "Weight: 170 lb\nNotes: one more" },
    ]);
    expect((await checkinsOf(id)).map((c) => c.id)).toEqual([made.id]);
    expect((await messagesOf(made.id)).map((m) => m.kind)).toEqual(["questionnaire", "photo", "photo", "photo", "questionnaire"]);
    expect((await listTray(db, id)).held).toHaveLength(0);
  });

  it("leaves them held when the usual day already has a check-in", async () => {
    const id = await add("Morgan Sample");
    await importFor("Morgan Sample", [
      { date: "10/12/26", time: "9:00:00 AM", photo: await img(13) },
      { date: "10/13/26", time: "9:00:00 AM", photo: await img(14) },
    ]);
    await move(id, "2026-10-12", "2026-10-13");
    expect(await placeMovedDay(db, id, MOVE)).toEqual({ placed: 0, week: null, left: 1 });
    expect(await checkinsOf(id)).toHaveLength(1);
    await expectNowDue(id);
    // Display-only both ways: removing the move brings the off-day label back.
    const [ex] = await db.select().from(schema.scheduleExceptions).where(eq(schema.scheduleExceptions.clientId, id));
    expect(await removeException(db, id, ex.id)).toBe(true);
    expect((await listTray(db, id)).held.map((m) => m.reason)).toEqual(["off_day"]);
  });

  it("shows now_due when a schedule change, not a move, makes the day a check-in day", async () => {
    const id = await add("Riley Specimen");
    await importFor("Riley Specimen", [{ date: "10/13/26", time: "9:00:00 AM", photo: await img(16) }]);
    expect((await listTray(db, id)).held.map((m) => m.reason)).toEqual(["off_day"]);
    await db.insert(schema.checkinSchedules).values({ clientId: id, effectiveFrom: "2026-10-06", days: [1, 2], mainWeekday: 1 });
    await expectNowDue(id);
  });

  it("keeps off_day for a held message whose day is still not a check-in day", async () => {
    const id = await add("Quinn Example");
    await importFor("Quinn Example", [{ date: "10/14/26", time: "9:00:00 AM", photo: await img(15) }]);
    await move(id, "2026-10-12", "2026-10-13");
    expect(await placeMovedDay(db, id, MOVE)).toEqual({ placed: 0, week: null, left: 0 });
    expect((await listTray(db, id)).held.map((m) => m.reason)).toEqual(["off_day"]);
  });

  it("does nothing for a malformed or unknown client", async () => {
    expect(await placeMovedDay(db, "not-a-uuid", MOVE)).toEqual({ placed: 0, week: null, left: 0 });
    expect(await placeMovedDay(db, "00000000-0000-4000-8000-000000000009", MOVE)).toEqual({ placed: 0, week: null, left: 0 });
  });
});
