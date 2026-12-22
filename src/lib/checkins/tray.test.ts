import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { and, asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applyMigrations } from "../../db/migrate-sql";
import * as schema from "../../db/schema";
import { testPg } from "../../db/test-pg";
import type { Db } from "../../db/types";
import { getClientDetail, listClients, markReviewed } from "../dashboard/queries";
import { openDiskPhotoStore } from "../photos/disk-store";
import type { PhotoStore } from "../photos/store";
import { correctField, relabelPose } from "./checkin-edits";
import { getCheckinView } from "./checkin-view";
import { importExport } from "./import";
import { setImportSettings } from "./import-settings";
import { clientReviews, dismissReviewItem } from "./needs-review";
import type { QuestionField } from "./questionnaire";
import { assignTemplate, saveTemplate } from "./questionnaire-store";
import { attachHeld, dismissHeld, listTray, returnToTray } from "./tray";
import { type ExportLine, makeExportZip } from "./zip-test-helpers";

// Fake exports only: fictional names, flat-colour images made with sharp.
const COACH = "Coach Demo";
const field = (key: string, question: string, type: QuestionField["type"]): QuestionField => ({ key, question, type, optional: false, min: null, max: null, units: type === "number" ? ["lb"] : [] });
const TEMPLATE = [field("w", "Weight", "number"), field("n", "Notes", "text")];

describe("the holding tray and needs-review items", () => {
  const pg = testPg();
  const db = drizzle(pg, { schema });
  let base = "";
  let store: PhotoStore;
  let lines: ExportLine[] = [];
  let run = 0;
  const now = new Date("2026-10-20T12:00:00Z");
  let riley = "";
  let alex = "";
  let add: (name: string, startDate?: string | null) => Promise<string>;
  let img: (i: number) => Promise<Buffer>;

  const line = (date: string, time: string, more: Partial<ExportLine>): ExportLine => ({ date, time, sender: "Riley Example", ...more });
  const imported = (extra: ExportLine[] = []) => importExport(db, store, makeExportZip([...lines, ...extra], ++run), { source: `run-${run}`, now });
  const checkinsOf = (clientId: string) => db.select().from(schema.checkins).where(eq(schema.checkins.clientId, clientId)).orderBy(asc(schema.checkins.receivedAt));
  const heldIds = async (clientId = riley) => (await listTray(db, clientId)).held.map((m) => m.id);
  const review = async (clientId = riley) => (await clientReviews(db, [clientId])).get(clientId)!;

  beforeAll(async () => {
    await applyMigrations((s) => pg.exec(s));
    base = await mkdtemp(path.join(tmpdir(), "tray-test-"));
    store = await openDiskPhotoStore(path.join(base, "photos"));
    await setImportSettings(db, { phoneTimeZone: "America/New_York", dateOrder: "MDY", coachNames: [COACH] });
    const template = await saveTemplate(db, null, { name: "Weekly", fields: TEMPLATE });
    if (!template.ok) throw new Error(template.message);
    add = async (name: string, startDate: string | null = "2026-10-05") => {
      const [c] = await db.insert(schema.clients).values({ displayName: name, whatsappName: name, timezone: "America/New_York", startDate, status: "active" }).returning();
      await db.insert(schema.checkinSchedules).values({ clientId: c.id, effectiveFrom: "2026-10-01", days: [1], mainWeekday: 1 });
      await assignTemplate(db, c.id, template.templateId);
      return c.id;
    };
    riley = await add("Riley Example");
    alex = await add("Alex Sample");
    img = (i: number) => sharp({ create: { width: 40, height: 60, channels: 3, background: { r: i * 40, g: 90, b: 200 } } }).jpeg().toBuffer();
    lines = [
      line("10/5/26", "9:00:00 AM", { photo: await img(0) }),
      line("10/5/26", "9:01:00 AM", { body: "Weight: 180 lb\nNotes: fine" }),
      line("10/11/26", "8:00:00 PM", { photo: await img(1) }), // Sunday, the day before week 2
      line("10/12/26", "9:00:00 AM", { photo: await img(2) }),
      line("10/12/26", "9:00:30 AM", { photo: await img(6), notInZip: true }),
      line("10/12/26", "9:01:00 AM", { body: "Weight: 18O lb\nNotes: ok" }),
      line("10/14/26", "9:00:00 AM", { photo: await img(3) }), // Wednesday
      line("10/14/26", "9:01:00 AM", { photo: await img(4) }),
      { date: "10/14/26", time: "10:00:00 AM", sender: "Someone Else", body: "hello" },
      line("10/19/26", "9:00:00 AM", { body: "Weight: 181 lb\nNotes: no photos" }), // a check-in day with no photos
    ];
    expect((await imported()).status).toBe("imported");
    const other = await importExport(db, store, makeExportZip([{ date: "10/5/26", time: "9:00:00 AM", sender: "Alex Sample", photo: await img(5) }], 90), { source: "alex", now });
    expect(other.status).toBe("imported");
  });

  afterAll(async () => {
    await pg.close();
    await rm(base, { recursive: true, force: true });
  });

  // Each test starts with every moved message back in the tray.
  beforeEach(async () => {
    for (const m of await db.select().from(schema.checkinMessages).where(eq(schema.checkinMessages.placedBy, "coach"))) {
      if (m.trayState === "attached") await returnToTray(db, { clientId: riley, messageId: m.id });
    }
    for (const m of (await listTray(db, riley)).dismissed) await returnToTray(db, { clientId: riley, messageId: m.id });
    await db.update(schema.checkins).set({ reviewedAt: null });
  });

  it("logs a move or a dismissal that could not be saved by its code, never the query's values", async () => {
    const failedQuery = () => Object.assign(new Error("Failed query: select 1\nparams: Riley Example"), { cause: { code: "57P01" } });
    const fails = () => { throw failedQuery(); };
    const broken = { select: fails, transaction: async () => fails() } as unknown as Db;
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const failed = { ok: false, message: "Could not save that. Try again." };
      expect(await dismissHeld(broken, { clientId: riley, messageIds: await heldIds() })).toEqual(failed);
      expect(await dismissReviewItem(broken, riley, "unknown_sender:Riley Example")).toEqual(failed);
      expect(await correctField(broken, { clientId: riley, messageId: (await heldIds())[0], key: "w", value: "180" })).toMatchObject({ ok: false });
      expect(logged.mock.calls.map(([, fields]) => fields)).toEqual(Array(3).fill({ error: "Error", code: "57P01" }));
      expect(JSON.stringify(logged.mock.calls)).not.toContain("Riley");
    } finally {
      logged.mockRestore();
    }
  });

  it("holds off-day photos and lists them oldest first", async () => {
    const { held, dismissed } = await listTray(db, riley);
    expect(held.map((m) => m.reason)).toEqual(["off_day", "off_day", "off_day", "questionnaire_without_photos"]);
    expect(held[0].sentAt < held[1].sentAt).toBe(true);
    expect(dismissed).toEqual([]);
    expect(await heldIds(alex)).toEqual([]);
  });

  it("attaches to a check-in without moving the day it is judged on", async () => {
    const [, week2] = await checkinsOf(riley);
    const [sunday] = await heldIds();
    expect(await attachHeld(db, { clientId: riley, messageIds: [sunday], target: week2.id })).toEqual({ ok: true });

    const [, after] = await checkinsOf(riley);
    expect(after.receivedAt).toEqual(week2.receivedAt);
    expect(after.firstAt!.getTime()).toBeLessThan(week2.firstAt!.getTime());
    const view = await getCheckinView(db, riley, week2.id, null);
    expect(view!.photos[0].id).toBe(sunday);
    expect(view!.photos.map((p) => p.pose)).toEqual([3, 1, 2]); // sent first, but the existing photos keep their numbers
    expect(await heldIds()).toHaveLength(3);
    expect((await getClientDetail(db, riley, now))!.checkinChoices[0].id).toBe(week2.id);
  });

  it("keeps a coach-placed message where it is through a re-import", async () => {
    const [, week2] = await checkinsOf(riley);
    const [sunday] = await heldIds();
    await attachHeld(db, { clientId: riley, messageIds: [sunday], target: week2.id });
    expect((await imported()).status).toBe("imported");
    const [m] = await db.select().from(schema.checkinMessages).where(eq(schema.checkinMessages.id, sunday));
    expect(m).toMatchObject({ checkinId: week2.id, trayState: "attached", placedBy: "coach" });
  });

  it("starts a new check-in on the messages' day, and removes it again when emptied", async () => {
    const before = await checkinsOf(riley);
    const ids = (await heldIds()).slice(1, 3);
    expect(await attachHeld(db, { clientId: riley, messageIds: ids, target: "new" })).toEqual({ ok: true });
    const after = await checkinsOf(riley);
    expect(after).toHaveLength(before.length + 1);
    const made = after[after.length - 1];
    expect(made).toMatchObject({ source: "import", dueDate: "2026-10-14", week: 2 });
    expect((await getCheckinView(db, riley, made.id, null))!.photos).toHaveLength(2);

    expect(await returnToTray(db, { clientId: riley, messageId: ids[0] })).toEqual({ ok: true, deletedCheckin: false });
    expect(await returnToTray(db, { clientId: riley, messageId: ids[1] })).toEqual({ ok: true, deletedCheckin: true });
    expect(await checkinsOf(riley)).toHaveLength(before.length);
    expect(await heldIds()).toHaveLength(4);
  });

  it("keeps a coach-made check-in on its day when a photo from another day joins it, and tracks an attached questionnaire", async () => {
    const ids = await heldIds();
    const question = ids[3];
    await attachHeld(db, { clientId: riley, messageIds: [question], target: "new" });
    const made = (await checkinsOf(riley)).at(-1)!;
    expect(made.body).toContain("no photos");
    expect(made.dueDate).toBe("2026-10-19");

    await attachHeld(db, { clientId: riley, messageIds: [ids[1]], target: made.id });
    const [after] = await db.select().from(schema.checkins).where(eq(schema.checkins.id, made.id));
    expect(after.receivedAt).toEqual(made.receivedAt);
    expect((await getCheckinView(db, riley, made.id, null))!.questionnaires[0].id).toBe(question);

    await returnToTray(db, { clientId: riley, messageId: question });
    const [back] = await db.select().from(schema.checkins).where(eq(schema.checkins.id, made.id));
    expect(back.body).toBe("");
  });

  it("clears a pose number when the photo goes back", async () => {
    const [, week2] = await checkinsOf(riley);
    const [sunday] = await heldIds();
    await attachHeld(db, { clientId: riley, messageIds: [sunday], target: week2.id });
    await db.update(schema.checkinMessages).set({ pose: 5 }).where(eq(schema.checkinMessages.id, sunday));
    await returnToTray(db, { clientId: riley, messageId: sunday });
    const [m] = await db.select().from(schema.checkinMessages).where(eq(schema.checkinMessages.id, sunday));
    expect(m).toMatchObject({ pose: null, checkinId: null, trayState: "held" });
  });

  it("dismisses and puts back", async () => {
    const ids = await heldIds();
    expect(await dismissHeld(db, { clientId: riley, messageIds: [ids[0]] })).toEqual({ ok: true });
    const tray = await listTray(db, riley);
    expect(tray.dismissed.map((m) => m.id)).toEqual([ids[0]]);
    expect(tray.held).toHaveLength(3);
    expect((await imported()).status).toBe("imported");
    expect((await listTray(db, riley)).dismissed.map((m) => m.id)).toEqual([ids[0]]);
    await returnToTray(db, { clientId: riley, messageId: ids[0] });
    expect(await heldIds()).toHaveLength(4);
  });

  it("moves nothing when any message already moved, was never held, or is another client's", async () => {
    const [a, b] = await heldIds();
    await dismissHeld(db, { clientId: riley, messageIds: [a] });
    const [, week2] = await checkinsOf(riley);
    expect((await attachHeld(db, { clientId: riley, messageIds: [a, b], target: week2.id })).ok).toBe(false);
    expect((await dismissHeld(db, { clientId: riley, messageIds: [a, b] })).ok).toBe(false);
    expect(await heldIds()).toContain(b);

    const [alexCheckin] = await checkinsOf(alex);
    expect((await attachHeld(db, { clientId: riley, messageIds: [b], target: alexCheckin.id })).ok).toBe(false);
    expect((await attachHeld(db, { clientId: alex, messageIds: [b], target: alexCheckin.id })).ok).toBe(false);
    expect((await returnToTray(db, { clientId: alex, messageId: a })).ok).toBe(false);
    expect((await attachHeld(db, { clientId: riley, messageIds: [], target: "new" })).ok).toBe(false);
    expect((await attachHeld(db, { clientId: riley, messageIds: [b], target: "" })).ok).toBe(false);
    expect((await attachHeld(db, { clientId: riley, messageIds: ["not-a-uuid"], target: "new" })).ok).toBe(false);
  });

  it("counts held messages, flagged answers and export items, and clears each from its cause", async () => {
    const first = await review();
    expect(first.held).toBe(4);
    expect(first.checkins.map((c) => [c.week, c.flaggedAnswers, c.photosNotStored])).toEqual([[2, 1, 1]]);
    expect(first.exports.map((e) => e.key)).toEqual(["unknown_sender:Someone Else"]);
    expect(first.total).toBe(3);
    expect((await listClients(db, now)).find((c) => c.id === riley)!.reviewCount).toBe(3);
    expect((await listClients(db, now)).find((c) => c.id === alex)!.reviewCount).toBe(0);

    await dismissHeld(db, { clientId: riley, messageIds: await heldIds() });
    expect((await review()).held).toBe(0);

    const [q] = await db
      .select()
      .from(schema.checkinMessages)
      .where(and(eq(schema.checkinMessages.clientId, riley), eq(schema.checkinMessages.kind, "questionnaire")))
      .orderBy(asc(schema.checkinMessages.sentAt))
      .offset(1);
    await correctField(db, { clientId: riley, messageId: q.id, key: "w", value: "180 lb" });
    expect((await review()).checkins[0].flaggedAnswers).toBe(0);
    await correctField(db, { clientId: riley, messageId: q.id, key: "w", value: "" });
    expect((await review()).checkins[0].flaggedAnswers).toBe(1);

    await markReviewed(db, riley, now);
    expect((await review()).checkins).toEqual([]);
  });

  it("keeps a dismissed export item quiet through the next export", async () => {
    const key = "unknown_sender:Someone Else";
    expect((await dismissReviewItem(db, riley, "made-up")).ok).toBe(false);
    expect((await dismissReviewItem(db, riley, key)).ok).toBe(true);
    expect((await review()).exports).toEqual([]);
    expect((await imported()).status).toBe("imported");
    expect((await review()).exports).toEqual([]);

    const more = (await imported([{ date: "10/15/26", time: "9:00:00 AM", sender: "Another Person", body: "hi" }])).status;
    expect(more).toBe("imported");
    expect((await review()).exports.map((e) => e.key)).toEqual(["unknown_sender:Another Person"]);
    const audit = await db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "checkin.review_dismiss"));
    expect(JSON.stringify(audit)).not.toContain("Someone Else");
  });

  describe("sending an imported message back to the tray", () => {
    // A move out of an imported check-in is for good, so each case has its own client and export.
    const MONDAY = "10/12/26";
    let next = 0;
    const scene = async (build: (sent: (time: string, more: Partial<ExportLine>) => ExportLine) => Promise<ExportLine[]>, startDate?: string | null) => {
      const name = `Sam Placeholder ${String.fromCharCode(65 + next++)}`;
      const clientId = await add(name, startDate);
      const sent: ExportLine[] = await build((time, more) => ({ date: MONDAY, time, sender: name, ...more }));
      const again = (extra: ExportLine[] = []) => importExport(db, store, makeExportZip([...sent, ...extra], ++run), { source: `run-${run}`, now });
      expect((await again()).status).toBe("imported");
      const rows = () => db.select().from(schema.checkinMessages).where(eq(schema.checkinMessages.clientId, clientId)).orderBy(asc(schema.checkinMessages.sentAt));
      return { clientId, name, again, rows };
    };
    /** The importer's two check-ins for one day: a stray photo, then the real one hours later with its questionnaire. */
    const split = () =>
      scene(async (sent) => [
        sent("9:00:00 AM", { photo: await img(0) }),
        sent("2:00:00 PM", { photo: await img(1) }),
        sent("2:10:00 PM", { photo: await img(2) }),
        sent("2:20:00 PM", { photo: await img(3) }),
        sent("2:30:00 PM", { body: "Weight: 180 lb\nNotes: fine" }),
      ]);
    const back = (clientId: string, messageId: string) => returnToTray(db, { clientId, messageId });

    it("removes a check-in left empty, as coach placement, and a re-import recreates nothing", async () => {
      const { clientId, again, rows } = await split();
      const [stray, real] = await checkinsOf(clientId);
      const [photo] = await rows();
      expect(photo).toMatchObject({ placedBy: "import", trayState: null, checkinId: stray.id });

      expect(await back(clientId, photo.id)).toEqual({ ok: true, deletedCheckin: true });
      const [m] = await rows();
      expect(m).toMatchObject({ placedBy: "coach", trayState: "held", checkinId: null, position: null, pose: null });
      expect((await checkinsOf(clientId)).map((c) => c.id)).toEqual([real.id]);
      expect((await listTray(db, clientId)).held.map((i) => i.id)).toEqual([photo.id]);
      const audit = await db.select().from(schema.auditLog).where(and(eq(schema.auditLog.action, "checkin.tray_return"), eq(schema.auditLog.entityId, photo.id)));
      expect(audit.map((a) => a.meta)).toEqual([{ from: "import", checkinId: stray.id, deletedCheckin: true, week: 2, dueDate: "2026-10-12", reviewed: false, questionnaires: 0 }]);

      const result = await again();
      expect(result.status).toBe("imported");
      expect(result.counts).toMatchObject({ checkinsNew: 0, messagesNew: 0, trayNew: 0 });
      expect((await checkinsOf(clientId)).map((c) => c.id)).toEqual([real.id]);
      expect((await rows())[0]).toMatchObject({ placedBy: "coach", trayState: "held", checkinId: null });
    });

    it("gives what arrives later in that check-in's span a new home, without bringing the photo back", async () => {
      const { clientId, name, again, rows } = await split();
      const [stray] = await checkinsOf(clientId);
      const [photo] = await rows();
      await back(clientId, photo.id);

      const form = { date: MONDAY, time: "9:05:00 AM", sender: name, body: "Weight: 181 lb\nNotes: later" };
      const late = await again([form]);
      expect(late.counts).toMatchObject({ checkinsNew: 0, trayNew: 1 });
      expect((await listTray(db, clientId)).held.map((i) => i.reason)).toEqual([null, "questionnaire_without_photos"]);

      const result = await again([form, { date: MONDAY, time: "9:10:00 AM", sender: name, photo: await img(4) }]);
      expect(result.counts).toMatchObject({ checkinsNew: 1, messagesNew: 1 });
      const made = (await checkinsOf(clientId))[0];
      expect(made.key).toBe(stray.key);
      expect(made.firstAt).toEqual((await rows()).find((r) => r.checkinId === made.id)!.sentAt);
      expect((await rows())[0]).toMatchObject({ trayState: "held", checkinId: null });
    });

    it("recomputes the times from the photos left, and keeps week, day, key and review", async () => {
      const { clientId, again, rows } = await split();
      const [, real] = await checkinsOf(clientId);
      await markReviewed(db, clientId, now);
      const [, first, middle, last] = await rows();

      expect(await back(clientId, first.id)).toEqual({ ok: true, deletedCheckin: false });
      const [, afterFirst] = await checkinsOf(clientId);
      expect(afterFirst).toMatchObject({ id: real.id, week: real.week, dueDate: real.dueDate, key: real.key, body: real.body });
      expect(afterFirst.reviewedAt).not.toBeNull(); // like attach and return, a move does not reopen it
      expect(afterFirst).toMatchObject({ receivedAt: middle.sentAt, firstAt: middle.sentAt, lastAt: last.sentAt });

      await back(clientId, last.id);
      const [, afterLast] = await checkinsOf(clientId);
      expect(afterLast).toMatchObject({ receivedAt: middle.sentAt, firstAt: middle.sentAt, lastAt: middle.sentAt });

      expect((await again()).counts).toMatchObject({ checkinsNew: 0, messagesNew: 0 });
      expect(await checkinsOf(clientId)).toHaveLength(2);
      expect((await heldIds(clientId)).sort()).toEqual([first.id, last.id].sort());
    });

    it("lets the unnumbered photos close up, and leaves the coach's numbers where they are", async () => {
      const { clientId, rows } = await split();
      const [, real] = await checkinsOf(clientId);
      const [, a, b, c] = await rows();
      await back(clientId, a.id);
      let view = await getCheckinView(db, clientId, real.id, null);
      expect(view!.photos.map((p) => [p.id, p.pose])).toEqual([[b.id, 1], [c.id, 2]]);

      await relabelPose(db, { clientId, checkinId: real.id, messageId: b.id, pose: 3 });
      await attachHeld(db, { clientId, messageIds: [a.id], target: real.id });
      await back(clientId, b.id);
      view = await getCheckinView(db, clientId, real.id, null);
      expect(view!.photos.find((p) => p.id === c.id)!.pose).toBe(2);
    });

    it("takes the questionnaires with the last photo and removes the check-in, each held for its own day", async () => {
      const { clientId, name, again, rows } = await scene(async (sent) => [
        sent("9:00:00 AM", { photo: await img(0) }),
        sent("9:01:00 AM", { body: "Weight: 180 lb\nNotes: fine" }),
        sent("2:00:00 PM", { photo: await img(1) }),
        { ...sent("9:00:00 AM", { body: "Weight: 181 lb\nNotes: wednesday" }), date: "10/14/26" },
      ]);
      const [first, second] = await checkinsOf(clientId);
      const [photo, monday, other, wednesday] = await rows();
      expect(monday.checkinId).toBe(first.id);
      await attachHeld(db, { clientId, messageIds: [wednesday.id], target: first.id });
      await markReviewed(db, clientId, now);

      expect(await back(clientId, photo.id)).toEqual({ ok: true, deletedCheckin: true });
      expect((await checkinsOf(clientId)).map((c) => c.id)).toEqual([second.id]);
      const after = await rows();
      expect(after.map((r) => [r.trayState, r.placedBy, r.trayReason, r.checkinId])).toEqual([
        ["held", "coach", null, null],
        ["held", "coach", "questionnaire_without_photos", null],
        [null, "import", null, second.id],
        ["held", "coach", "off_day", null],
      ]);
      const audit = await db.select().from(schema.auditLog).where(and(eq(schema.auditLog.action, "checkin.tray_return"), eq(schema.auditLog.entityId, photo.id)));
      expect(audit[0].meta).toMatchObject({ week: 2, dueDate: "2026-10-12", reviewed: true, questionnaires: 2 });
      expect(JSON.stringify(audit[0].meta)).not.toContain("Weight");

      // A later export follows none of them, and the coach can still place them.
      const result = await again([{ date: "10/12/26", time: "9:05:00 AM", sender: name, photo: await img(4) }]);
      expect(result.counts).toMatchObject({ checkinsNew: 1, messagesNew: 1 });
      expect((await rows()).filter((r) => r.trayState === "held")).toHaveLength(3);
      expect(await attachHeld(db, { clientId, messageIds: [monday.id], target: second.id })).toEqual({ ok: true });
      expect((await checkinsOf(clientId)).find((c) => c.id === second.id)!.body).toContain("Weight: 180 lb");
      expect(other.checkinId).toBe(second.id);
    });

    it("leaves a manual check-in holding a questionnaire when the last photo goes", async () => {
      const { clientId, rows } = await scene(async (sent) => [sent("9:00:00 AM", { photo: await img(0) }), sent("9:01:00 AM", { body: "Weight: 180 lb\nNotes: fine" })]);
      const [photo, question] = await rows();
      await back(clientId, question.id);
      await back(clientId, photo.id);
      const [manual] = await db.insert(schema.checkins).values({ clientId, receivedAt: now, week: 3, body: "Typed by the coach" }).returning();
      await attachHeld(db, { clientId, messageIds: [photo.id, question.id], target: manual.id });
      expect(await back(clientId, photo.id)).toEqual({ ok: true, deletedCheckin: false });
      expect((await rows())[1]).toMatchObject({ checkinId: manual.id, trayState: "attached" });
      expect((await checkinsOf(clientId)).map((c) => c.id)).toEqual([manual.id]);
    });

    it("takes the times from an attached photo when it is all that remains", async () => {
      const { clientId, rows } = await scene(async (sent) => [
        sent("9:00:00 AM", { photo: await img(0) }),
        { ...sent("9:00:00 AM", { photo: await img(1) }), date: "10/11/26" }, // Sunday: an off-day photo in the tray
      ]);
      const [sunday, monday] = await rows();
      const [c] = await checkinsOf(clientId);
      await attachHeld(db, { clientId, messageIds: [sunday.id], target: c.id });
      expect((await checkinsOf(clientId))[0].receivedAt).toEqual(monday.sentAt); // an attached photo is not judged

      expect(await back(clientId, monday.id)).toEqual({ ok: true, deletedCheckin: false });
      const [after] = await checkinsOf(clientId);
      expect(after).toMatchObject({ receivedAt: sunday.sentAt, firstAt: sunday.sentAt, lastAt: sunday.sentAt, week: c.week, dueDate: c.dueDate });
    });

    it("keeps an attached photo's number when another photo leaves", async () => {
      const { clientId, rows } = await scene(async (sent) => [
        { ...sent("9:00:00 AM", { photo: await img(0) }), date: "10/11/26" },
        sent("9:00:00 AM", { photo: await img(1) }),
        sent("9:05:00 AM", { photo: await img(2) }),
      ]);
      const [c] = await checkinsOf(clientId);
      const [sunday, first, second] = await rows();
      await attachHeld(db, { clientId, messageIds: [sunday.id], target: c.id });
      expect((await rows())[0].pose).toBe(3);
      await back(clientId, first.id);
      const view = await getCheckinView(db, clientId, c.id, null);
      expect(view!.photos.map((p) => [p.id, p.pose])).toEqual([[sunday.id, 3], [second.id, 2]]);
    });

    it("numbers later weeks from what survives when the first check-in goes and there is no start date", async () => {
      const { clientId, name, rows } = await scene(async (sent) => [
        { ...sent("9:00:00 AM", { photo: await img(0) }), date: "10/5/26" },
        sent("9:00:00 AM", { photo: await img(1) }),
        { ...sent("9:00:00 AM", { photo: await img(2) }), date: "10/21/26" }, // Wednesday, held
      ], null);
      const [week1, week2] = await checkinsOf(clientId);
      expect([week1.week, week2.week]).toEqual([1, 2]);
      const [first, second, wednesday] = await rows();
      await back(clientId, first.id);

      // Newer than the removed check-in's export: it no longer holds that day.
      const later = [
        { date: "10/12/26", time: "9:00:00 AM", sender: name, photo: await img(1) },
        { date: "10/26/26", time: "9:00:00 AM", sender: name, photo: await img(3) },
      ];
      expect(second.checkinId).toBe(week2.id);
      expect((await importExport(db, store, makeExportZip(later, ++run), { source: `run-${run}`, now })).counts.checkinsNew).toBe(1);
      expect((await checkinsOf(clientId)).at(-1)!.week).toBe(4);

      await attachHeld(db, { clientId, messageIds: [wednesday.id], target: "new" });
      const made = (await checkinsOf(clientId)).find((c) => c.dueDate === "2026-10-21");
      expect(made!.week).toBe(3);
    });

    it("takes the client back to waiting once the day's only check-in is removed", async () => {
      const { clientId, rows } = await scene(async (sent) => [{ ...sent("9:00:00 AM", { photo: await img(0) }), date: "10/19/26" }]);
      const statusOf = async () => (await listClients(db, now)).find((c) => c.id === clientId)!.status;
      expect(await statusOf()).toMatchObject({ display: "to_review", count: 1 });
      const [photo] = await rows();
      await back(clientId, photo.id);
      expect(await statusOf()).toMatchObject({ display: "waiting", count: 0 });
    });

    it("sends a questionnaire back the same way, and removes the check-in once nothing is left", async () => {
      const { clientId, again, rows } = await scene(async (sent) => [sent("9:00:00 AM", { photo: await img(0) }), sent("9:01:00 AM", { body: "Weight: 180 lb\nNotes: fine" })]);
      const [photo, question] = await rows();
      expect(await back(clientId, question.id)).toEqual({ ok: true, deletedCheckin: false });
      expect((await checkinsOf(clientId))[0].body).toBe("");
      expect((await again()).counts).toMatchObject({ messagesNew: 0, trayNew: 0 });
      expect((await rows())[1]).toMatchObject({ placedBy: "coach", trayState: "held", checkinId: null });
      expect(await back(clientId, photo.id)).toEqual({ ok: true, deletedCheckin: true });
      expect(await checkinsOf(clientId)).toEqual([]);
    });

    it("can be dismissed, put back, attached elsewhere and sent back again without losing it", async () => {
      const { clientId, again, rows } = await split();
      const [, real] = await checkinsOf(clientId);
      const [photo] = await rows();
      await back(clientId, photo.id);
      expect((await back(clientId, photo.id)).ok).toBe(false); // already in the tray

      expect(await dismissHeld(db, { clientId, messageIds: [photo.id] })).toEqual({ ok: true });
      expect((await again()).counts.checkinsNew).toBe(0);
      expect((await listTray(db, clientId)).dismissed.map((m) => m.id)).toEqual([photo.id]);
      expect(await back(clientId, photo.id)).toEqual({ ok: true, deletedCheckin: false });

      const before = (await checkinsOf(clientId))[0];
      expect(await attachHeld(db, { clientId, messageIds: [photo.id], target: real.id })).toEqual({ ok: true });
      expect((await checkinsOf(clientId))[0].receivedAt).toEqual(before.receivedAt); // it moved in as the coach's, so it is not judged
      expect((await again()).counts.checkinsNew).toBe(0);
      expect((await rows())[0]).toMatchObject({ checkinId: real.id, trayState: "attached", placedBy: "coach" });

      // Now an ordinary coach-attached photo: it leaves, and the check-in it joined stays.
      expect(await back(clientId, photo.id)).toEqual({ ok: true, deletedCheckin: false });
      expect((await rows())[0]).toMatchObject({ checkinId: null, trayState: "held", placedBy: "coach" });

      expect(await attachHeld(db, { clientId, messageIds: [photo.id], target: "new" })).toEqual({ ok: true });
      expect(await checkinsOf(clientId)).toHaveLength(2);
      expect(await back(clientId, photo.id)).toEqual({ ok: true, deletedCheckin: true });
      expect(await checkinsOf(clientId)).toHaveLength(1);
      expect(await heldIds(clientId)).toEqual([photo.id]);
    });

    it("removes an imported check-in when its last message is one the coach attached, but never a manual one", async () => {
      const { clientId, rows } = await split();
      const [stray, real] = await checkinsOf(clientId);
      const [photo, other] = await rows();
      await back(clientId, other.id);
      await attachHeld(db, { clientId, messageIds: [other.id], target: stray.id });
      expect(await back(clientId, photo.id)).toEqual({ ok: true, deletedCheckin: false }); // the attached photo keeps it alive
      expect((await checkinsOf(clientId))[0].receivedAt).toEqual(other.sentAt);
      expect(await back(clientId, other.id)).toEqual({ ok: true, deletedCheckin: true });
      expect((await checkinsOf(clientId)).map((c) => c.id)).toEqual([real.id]);

      const [manual] = await db.insert(schema.checkins).values({ clientId, receivedAt: now, week: 3, body: "Typed by the coach" }).returning();
      await attachHeld(db, { clientId, messageIds: [photo.id], target: manual.id });
      expect(await back(clientId, photo.id)).toEqual({ ok: true, deletedCheckin: false });
      const [kept] = await db.select().from(schema.checkins).where(eq(schema.checkins.id, manual.id));
      expect(kept.body).toBe("Typed by the coach");
    });

    it("moves the needs-review counts with the photo", async () => {
      const { clientId, rows } = await scene(async (sent) => [sent("9:00:00 AM", { photo: await img(0) }), sent("9:00:30 AM", { photo: await img(1), notInZip: true })]);
      expect((await review(clientId)).checkins.map((c) => c.photosNotStored)).toEqual([1]);
      expect((await review(clientId)).held).toBe(0);
      const missing = (await rows())[1];
      await back(clientId, missing.id);
      expect(await review(clientId)).toMatchObject({ held: 1, checkins: [] });
      expect((await listTray(db, clientId)).held[0].problem).toBe("missing_from_zip");
    });

    it("refuses another client's message and nothing moves", async () => {
      const { clientId, rows } = await split();
      const [photo] = await rows();
      expect((await back(alex, photo.id)).ok).toBe(false);
      expect((await rows())[0]).toMatchObject({ placedBy: "import", trayState: null });
      expect((await back(clientId, "not-a-uuid")).ok).toBe(false);
    });
  });
});
