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
import { getClientDetail, markReviewed } from "../dashboard/queries";
import { openDiskPhotoStore } from "../photos/disk-store";
import type { PhotoStore } from "../photos/store";
import { correctField, relabelPose } from "./checkin-edits";
import { getCheckinView } from "./checkin-view";
import { importExport } from "./import";
import { setImportSettings } from "./import-settings";
import type { QuestionField } from "./questionnaire";
import { assignTemplate, saveTemplate } from "./questionnaire-store";
import { returnToTray } from "./tray";
import { type ExportLine, makeExportZip } from "./zip-test-helpers";

// Fake exports only: fictional names, flat-colour images made with sharp.
const COACH = "Coach Demo";
const f = (key: string, question: string, type: QuestionField["type"], units: string[] = []): QuestionField => ({
  key,
  question,
  type,
  optional: false,
  min: type === "scale" ? 1 : null,
  max: type === "scale" ? 10 : null,
  units,
});
const TEMPLATE = [f("w", "Weight", "number", ["lb"]), f("s", "Sleep", "scale"), f("n", "Notes", "text")];
const SECRET = "tired legs, private note";

describe("the check-in page", () => {
  const pg = testPg();
  const queries: string[] = [];
  const db = drizzle(pg, { schema, logger: { logQuery: (q) => void queries.push(q) } });
  let base = "";
  let store: PhotoStore;
  const img: Buffer[] = [];
  const now = new Date("2026-11-03T12:00:00Z");
  let riley = "";
  let alex = "";
  let lines: ExportLine[] = [];
  const id = { week1: "", week2: "", alexCheckin: "", questionnaire: "", manual: "", alexQuestionnaire: "" };

  const line = (date: string, time: string, more: Partial<ExportLine>): ExportLine => ({ date, time, sender: "Riley Example", ...more });
  const reimport = (more: ExportLine[] = [], seq = 40) =>
    importExport(db, store, makeExportZip([...lines, ...more], seq), { source: "again", now });
  const photoRows = (checkinId: string) =>
    db
      .select()
      .from(schema.checkinMessages)
      .where(and(eq(schema.checkinMessages.checkinId, checkinId), eq(schema.checkinMessages.kind, "photo")))
      .orderBy(asc(schema.checkinMessages.sentAt));
  const coachFields = async (messageId: string) =>
    (await db.select().from(schema.checkinMessages).where(eq(schema.checkinMessages.id, messageId)))[0].coachFields as Record<string, { raw: string; value: unknown; unit: unknown }>;
  const correct = (key: string, value: string, messageId = id.questionnaire, clientId = riley) => correctField(db, { clientId, messageId, key, value });
  const poses = async (checkinId: string) => (await getCheckinView(db, riley, checkinId, null))?.photos.map((p) => p.pose);

  beforeAll(async () => {
    await applyMigrations((s) => pg.exec(s));
    base = await mkdtemp(path.join(tmpdir(), "checkin-page-test-"));
    store = await openDiskPhotoStore(path.join(base, "photos"));
    for (let i = 0; i < 12; i++) {
      img.push(await sharp({ create: { width: 40, height: 60, channels: 3, background: { r: i * 20, g: 90, b: 240 - i * 15 } } }).jpeg().toBuffer());
    }
    await setImportSettings(db, { phoneTimeZone: "America/New_York", dateOrder: "MDY", coachNames: [COACH] });
    const template = await saveTemplate(db, null, { name: "Weekly", fields: TEMPLATE });
    if (!template.ok) throw new Error(template.message);
    const addClient = async (name: string) => {
      const [c] = await db.insert(schema.clients).values({ displayName: name, whatsappName: name, timezone: "America/Chicago", startDate: "2026-10-05" }).returning();
      await db.insert(schema.checkinSchedules).values({ clientId: c.id, effectiveFrom: "2026-10-01", days: [1], mainWeekday: 1 });
      await assignTemplate(db, c.id, template.templateId);
      return c.id;
    };
    riley = await addClient("Riley Example");
    alex = await addClient("Alex Sample");

    lines = [
      line("10/5/26", "9:00:00 AM", { photo: img[0] }),
      line("10/5/26", "9:00:30 AM", { photo: img[1] }),
      line("10/5/26", "9:01:00 AM", { body: `Hi coach\n\n  Weight: 182 lb\nSleep: 7\nNotes: ${SECRET}` }),
      line("10/12/26", "9:00:00 AM", { photo: img[2] }),
      line("10/12/26", "9:00:30 AM", { photo: img[3] }),
      line("10/12/26", "9:00:50 AM", { photo: img[4], notInZip: true }),
      line("10/12/26", "9:01:00 AM", { body: "Weight: 18O lb\nNotes: fine" }),
    ];
    const first = await importExport(db, store, makeExportZip(lines), { source: "first", now });
    expect(first.status).toBe("imported");
    const cks = await db.select().from(schema.checkins).where(eq(schema.checkins.clientId, riley)).orderBy(asc(schema.checkins.week));
    [id.week1, id.week2] = cks.map((c) => c.id);
    const qs = await db
      .select()
      .from(schema.checkinMessages)
      .where(and(eq(schema.checkinMessages.clientId, riley), eq(schema.checkinMessages.kind, "questionnaire")))
      .orderBy(asc(schema.checkinMessages.sentAt));
    id.questionnaire = qs[1].id;

    const other = await importExport(
      db,
      store,
      makeExportZip([
        { date: "10/5/26", time: "9:00:00 AM", sender: "Alex Sample", photo: img[5] },
        { date: "10/5/26", time: "9:01:00 AM", sender: "Alex Sample", body: "Weight: 150 lb\nSleep: 5\nNotes: ok" },
      ]),
      { source: "alex", now },
    );
    expect(other.status).toBe("imported");
    const [alexCheckin] = await db.select().from(schema.checkins).where(eq(schema.checkins.clientId, alex));
    id.alexCheckin = alexCheckin.id;
    const [alexQ] = await db
      .select()
      .from(schema.checkinMessages)
      .where(and(eq(schema.checkinMessages.clientId, alex), eq(schema.checkinMessages.kind, "questionnaire")));
    id.alexQuestionnaire = alexQ.id;
  });

  afterAll(async () => {
    await pg.close();
    await rm(base, { recursive: true, force: true });
  });

  describe("getCheckinView", () => {
    it("gives null for bad ids and for another client's check-in", async () => {
      expect(await getCheckinView(db, "not-a-uuid", id.week1, null)).toBeNull();
      expect(await getCheckinView(db, riley, "------------------------------------", null)).toBeNull();
      expect(await getCheckinView(db, riley, id.alexCheckin, null)).toBeNull();
      expect(await getCheckinView(db, alex, id.week1, null)).toBeNull();
      expect(await getCheckinView(db, "00000000-0000-4000-8000-000000000000", id.week1, null)).toBeNull();
    });

    it("lists photos in send order with poses, keeping a photo that was not stored", async () => {
      const v = await getCheckinView(db, riley, id.week2, null);
      expect(v?.checkin.week).toBe(2);
      expect(v?.photos.map((p) => [p.pose, p.sha256 !== null, p.problem])).toEqual([
        [1, true, null],
        [2, true, null],
        [3, false, "missing_from_zip"],
      ]);
      expect(v?.photos[0].viewHeight).toBe(60);
      expect(v?.previous?.id).toBe(id.week1);
      expect(v?.next).toBeNull();
    });

    it("compares with the previous check-in by default, or an earlier one of this client only", async () => {
      expect((await getCheckinView(db, riley, id.week2, null))?.compare?.checkin.id).toBe(id.week1);
      expect((await getCheckinView(db, riley, id.week2, id.week1))?.compare?.checkin.id).toBe(id.week1);
      const foreign = await getCheckinView(db, riley, id.week2, id.alexCheckin);
      expect(foreign?.compare?.checkin.id).toBe(id.week1);
      expect(foreign?.compare?.photos).toHaveLength(2);
      expect((await getCheckinView(db, riley, id.week2, "nonsense"))?.compare?.checkin.id).toBe(id.week1);
    });

    it("says there is nothing to compare with on the first check-in, even if a later one is asked for", async () => {
      expect((await getCheckinView(db, riley, id.week1, id.week2))?.compare).toBeNull();
    });

    it("gives one field per question in template order, with flags, and the original as sent", async () => {
      const v = await getCheckinView(db, riley, id.week2, null);
      const m = v?.questionnaires[0];
      expect(m?.fields.map((x) => [x.key, x.raw, x.flag])).toEqual([
        ["w", "18O lb", "invalid"],
        ["s", null, "missing"],
        ["n", "fine", null],
      ]);
      const week1 = await getCheckinView(db, riley, id.week1, null);
      expect(week1?.questionnaires[0].text).toBe(`Hi coach\n\n  Weight: 182 lb\nSleep: 7\nNotes: ${SECRET}`);
    });

    it("shows only the original for a message with no version", async () => {
      const at = new Date("2026-10-05T14:02:00Z");
      const [m] = await db
        .insert(schema.checkinMessages)
        .values({ clientId: riley, fingerprint: "no-version", checkinId: id.week1, kind: "questionnaire", sentAt: at, wallTime: "x", text: "Free text", textAsOf: at })
        .returning();
      const v = await getCheckinView(db, riley, id.week1, null);
      expect(v?.questionnaires.find((q) => q.id === m.id)?.fields).toEqual([]);
      expect((await correct("w", "180 lb", m.id)).ok).toBe(false);
      await db.delete(schema.checkinMessages).where(eq(schema.checkinMessages.id, m.id));
    });

    it("works for a manual check-in, which has only a body", async () => {
      const [c] = await db
        .insert(schema.checkins)
        .values({ clientId: alex, receivedAt: new Date("2026-10-13T12:00:00Z"), week: 2, body: "Manual note" })
        .returning();
      id.manual = c.id;
      const v = await getCheckinView(db, alex, c.id, null);
      expect(v?.checkin.body).toBe("Manual note");
      expect(v?.photos).toEqual([]);
      expect(v?.questionnaires).toEqual([]);
      expect(v?.compare?.checkin.id).toBe(id.alexCheckin);
    });
  });

  describe("correctField", () => {
    it("saves a typed answer as raw, value and unit, audited without the answer", async () => {
      expect(await correct("w", " 181.5 lb ")).toEqual({ ok: true, changed: true, cleared: false });
      expect((await coachFields(id.questionnaire)).w).toEqual({ raw: "181.5 lb", value: 181.5, unit: "lb" });
      const audit = await db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "checkin.correct"));
      expect(audit.at(-1)?.meta).toEqual({ key: "w", cleared: false });
      expect(JSON.stringify(audit)).not.toContain("181.5");
    });

    it("the typed answer shows as the coach's, beside the imported one", async () => {
      const v = await getCheckinView(db, riley, id.week2, null);
      const w = v?.questionnaires[0].fields[0];
      expect(w?.coach?.raw).toBe("181.5 lb");
      expect(w?.raw).toBe("18O lb");
    });

    it("refuses an invalid answer with a field error and saves nothing", async () => {
      const before = await coachFields(id.questionnaire);
      const result = await correct("s", "eleven");
      expect(result.ok).toBe(false);
      expect(result).toEqual({ ok: false, fieldError: "Enter a number from 1 to 10." });
      const number = await correct("w", "18O");
      expect(number).toEqual({ ok: false, fieldError: "Enter a number, with lb after it if you like." });
      expect(await coachFields(id.questionnaire)).toEqual(before);
    });

    it("removes the answer on empty input, so the imported one shows again", async () => {
      await correct("n", "typed");
      expect(await correct("n", "   ")).toEqual({ ok: true, changed: true, cleared: true });
      expect((await coachFields(id.questionnaire)).n).toBeUndefined();
      expect(await correct("n", "")).toEqual({ ok: true, changed: false, cleared: true });
      const v = await getCheckinView(db, riley, id.week2, null);
      expect(v?.questionnaires[0].fields[2].coach).toBeNull();
    });

    it("keeps both of two quick saves on different fields", async () => {
      const results = await Promise.all([correct("s", "8"), correct("n", "both stay")]);
      expect(results.every((r) => r.ok)).toBe(true);
      const held = await coachFields(id.questionnaire);
      expect(held.s.value).toBe(8);
      expect(held.n.value).toBe("both stay");
      expect(held.w.value).toBe(181.5);
    });

    it("refuses another client's message and a key that is not in the version", async () => {
      expect(await correct("w", "150 lb", id.alexQuestionnaire)).toEqual({ ok: false, message: "That message is not in this client's check-ins." });
      expect(await coachFields(id.alexQuestionnaire)).toEqual({});
      expect((await correct("bogus", "1")).ok).toBe(false);
      expect((await correct("w", "150 lb", "not-a-uuid")).ok).toBe(false);
      const photo = (await photoRows(id.week1))[0];
      expect((await correct("w", "150 lb", photo.id)).ok).toBe(false);
    });
  });

  describe("relabelPose", () => {
    const relabel = (messageId: string, pose: number, checkinId = id.week1, clientId = riley) => relabelPose(db, { clientId, checkinId, messageId, pose });

    it("swaps with the photo holding the number, writing every photo", async () => {
      const [a, b] = await photoRows(id.week1);
      expect(await relabel(a.id, 2)).toEqual({ ok: true, changed: true });
      expect((await photoRows(id.week1)).map((p) => p.pose)).toEqual([2, 1]);
      expect(await poses(id.week1)).toEqual([2, 1]);
      expect(await relabel(b.id, 1)).toEqual({ ok: true, changed: false });
      const audit = await db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "checkin.relabel_pose"));
      expect(audit.at(-1)?.meta).toEqual({ checkinId: id.week1, from: 1, to: 2 });
    });

    it("moves to the spare number, and refuses anything past it", async () => {
      const rows = await photoRows(id.week2);
      expect(await relabel(rows[2].id, 4, id.week2)).toEqual({ ok: true, changed: true });
      expect(await poses(id.week2)).toEqual([1, 2, 4]);
      for (const bad of [0, -1, 1.5, 6, Number.NaN]) expect((await relabel(rows[2].id, bad, id.week2)).ok).toBe(false);
      await relabel(rows[2].id, 3, id.week2);
    });

    it("never leaves duplicates when two relabels race", async () => {
      const rows = await photoRows(id.week2);
      await Promise.all([relabel(rows[0].id, 2, id.week2), relabel(rows[1].id, 3, id.week2), relabel(rows[2].id, 1, id.week2)]);
      const stored = (await photoRows(id.week2)).map((p) => p.pose);
      expect(new Set(stored).size).toBe(3);
    });

    it("locks the client before the check-in, the order an import takes them in, so the two cannot deadlock", async () => {
      const [a] = await photoRows(id.week1);
      queries.length = 0;
      await relabel(a.id, 1);
      const locked = queries.filter((q) => q.endsWith("for update")).map((q) => /from "(\w+)"/.exec(q)?.[1]);
      expect(locked).toEqual(["clients", "checkins"]);
      await relabel(a.id, 2);
    });

    it("refuses another client's check-in and a photo from another check-in", async () => {
      const mine = (await photoRows(id.week1))[0];
      const theirs = (await photoRows(id.alexCheckin))[0];
      expect((await relabel(mine.id, 1, id.week1, alex)).ok).toBe(false);
      expect((await relabel(theirs.id, 1, id.alexCheckin, riley)).ok).toBe(false);
      expect((await relabel(theirs.id, 1, id.week1, riley)).ok).toBe(false);
      expect((await relabel(mine.id, 1, id.week2, riley)).ok).toBe(false);
      expect((await photoRows(id.alexCheckin))[0].pose).toBeNull();
    });

    it("the database refuses a pose below 1", async () => {
      const [p] = await photoRows(id.week1);
      await expect(db.update(schema.checkinMessages).set({ pose: 0 }).where(eq(schema.checkinMessages.id, p.id))).rejects.toThrow();
    });
  });

  describe("a re-import", () => {
    it("leaves coach fields and poses alone, and a new photo takes a free number", async () => {
      const held = await coachFields(id.questionnaire);
      const week1Poses = (await photoRows(id.week1)).map((p) => p.pose);
      const week2Poses = (await photoRows(id.week2)).map((p) => p.pose);
      const edited = lines.map((l) => (l.body?.startsWith("Weight: 18O") ? { ...l, body: "Weight: 18O lb\nSleep: 2\nNotes: changed" } : l));
      lines = edited;
      const result = await reimport([line("10/12/26", "9:02:00 AM", { photo: img[6] }), line("11/2/26", "9:00:00 AM", { body: "later" })]);
      expect(result.status).toBe("imported");
      expect(await coachFields(id.questionnaire)).toEqual(held);
      expect((await photoRows(id.week1)).map((p) => p.pose)).toEqual(week1Poses);
      const after = await photoRows(id.week2);
      expect(after.slice(0, 3).map((p) => p.pose)).toEqual(week2Poses);
      expect(after[3].pose).toBeNull();
      const shown = (await poses(id.week2)) ?? [];
      expect(new Set(shown).size).toBe(4);
      expect(shown[3]).toBe(4);
      // The refreshed import reached the message, and the coach's answer still wins beside it.
      const field = (await getCheckinView(db, riley, id.week2, null))?.questionnaires[0].fields[1];
      expect(field?.raw).toBe("2");
      expect(field?.coach?.value).toBe(8);
    });
  });

  describe("getClientDetail", () => {
    it("gives pose 1 of the latest check-in and of the one before it, following a relabel", async () => {
      // The race above may have left the photo that was not stored at pose 1; that case is the next assertion's.
      const missing = (await photoRows(id.week2)).find((p) => p.photoSha256 === null);
      if (missing) await relabelPose(db, { clientId: riley, checkinId: id.week2, messageId: missing.id, pose: 1 });
      const notStored = await getClientDetail(db, riley, now);
      expect(notStored?.poseOne).toMatchObject({ latest: null, latestHasPhotos: true });
      if (missing) await relabelPose(db, { clientId: riley, checkinId: id.week2, messageId: missing.id, pose: 3 });

      const detail = await getClientDetail(db, riley, now);
      expect(detail?.latest?.id).toBe(id.week2);
      const week2 = await getCheckinView(db, riley, id.week2, null);
      expect(detail?.poseOne?.latest?.id).toBe(week2?.photos.find((p) => p.pose === 1)?.id);
      expect(detail?.poseOne?.previous?.week).toBe(1);
      const week1 = (await photoRows(id.week1)).find((p) => p.pose === 1);
      expect(detail?.poseOne?.previous?.photo?.id).toBe(week1?.id);
    });

    it("says when the latest check-in has no photos", async () => {
      const detail = await getClientDetail(db, alex, now);
      expect(detail?.latest?.id).toBe(id.manual);
      expect(detail?.poseOne).toMatchObject({ latest: null, latestHasPhotos: false, previous: { week: 1 } });
    });

    it("has no pair before any check-in", async () => {
      const [c] = await db.insert(schema.clients).values({ displayName: "Sam Placeholder", timezone: "UTC" }).returning();
      expect((await getClientDetail(db, c.id, now))?.poseOne).toBeNull();
    });
  });

  it("markReviewed marks this client's check-ins and no one else's", async () => {
    await markReviewed(db, riley, now);
    expect((await getCheckinView(db, riley, id.week2, null))?.checkin.reviewed).toBe(true);
    expect((await getCheckinView(db, alex, id.alexCheckin, null))?.checkin.reviewed).toBe(false);
  });

  it("after an imported photo goes back to the tray, shows the rest renumbered and the check-in's times moved", async () => {
    const [c] = await db.insert(schema.clients).values({ displayName: "Jordan Placeholder", whatsappName: "Jordan Placeholder", timezone: "America/Chicago", startDate: "2026-10-05" }).returning();
    await db.insert(schema.checkinSchedules).values({ clientId: c.id, effectiveFrom: "2026-10-01", days: [1], mainWeekday: 1 });
    const sent = (date: string, time: string, photo: Buffer): ExportLine => ({ date, time, sender: "Jordan Placeholder", photo });
    const result = await importExport(db, store, makeExportZip([sent("10/5/26", "9:00:00 AM", img[7]), sent("10/12/26", "9:00:00 AM", img[8]), sent("10/12/26", "9:05:00 AM", img[9])], 60), { source: "jordan", now });
    expect(result.status).toBe("imported");
    const [, week2] = await db.select().from(schema.checkins).where(eq(schema.checkins.clientId, c.id)).orderBy(asc(schema.checkins.week));
    const [first, second] = await photoRows(week2.id);

    expect(await returnToTray(db, { clientId: c.id, messageId: first.id })).toEqual({ ok: true, deletedCheckin: false });
    const v = await getCheckinView(db, c.id, week2.id, null);
    expect(v?.photos.map((p) => [p.id, p.pose])).toEqual([[second.id, 1]]);
    expect(v?.checkin).toMatchObject({ week: 2, receivedAt: second.sentAt });
    expect((await getClientDetail(db, c.id, now))?.poseOne?.latest?.id).toBe(second.id);
  });
});
