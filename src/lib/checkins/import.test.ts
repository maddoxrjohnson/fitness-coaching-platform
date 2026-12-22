import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "../../db/schema";
import { applyMigrations } from "../../db/migrate-sql";
import { openDiskPhotoStore, type DiskPhotoStore } from "../photos/disk-store";
import type { PhotoStore } from "../photos/store";
import { refreshCheckins } from "./checkin-refresh";
import { sourceFingerprint } from "./export-sort";
import { importExport } from "./import";
import { getImportSettings, setImportSettings } from "./import-settings";
import type { FillResult, QuestionField } from "./questionnaire";
import { clientReviews } from "./needs-review";
import { assignTemplate, getLatestVersion, saveTemplate } from "./questionnaire-store";
import { attachHeld, listTray } from "./tray";
import { makeZip } from "./zip-test-helpers";
import { testPg } from "../../db/test-pg";

// Fake exports only: fictional names, flat-colour images made with sharp.
const LRM = "‎";
const NNBSP = " ";
const COACH = "Coach Demo";

/** `fileTime` names the photo when it differs from the header time (WhatsApp keeps the name when header times shift). */
type Msg = { date: string; time: string; fileTime?: string; sender: string; body?: string; photo?: Buffer; caption?: string; notInZip?: boolean; omitted?: boolean };

/** An iPhone export zip. Photos are numbered from `seq` as iPhone does, so two exports number them differently. */
function exportZip(msgs: readonly Msg[], seq = 1): Buffer {
  const files: { name: string; data: Buffer; method: 0 }[] = [];
  const lines = msgs.map((m) => {
    let body = m.body ?? "";
    if (m.omitted) body = `${LRM}image omitted${m.caption ? `\n${m.caption}` : ""}`;
    if (m.photo) {
      const name = `${String(seq++).padStart(8, "0")}-PHOTO-${`${m.date}-${m.fileTime ?? m.time}`.replace(/[^0-9A-Za-z]+/g, "-")}.jpg`;
      if (!m.notInZip) files.push({ name, data: m.photo, method: 0 });
      body = `${LRM}<attached: ${name}>${m.caption ? `\n${m.caption}` : ""}`;
    }
    return `[${m.date}, ${m.time.replace(" ", NNBSP)}] ${m.sender}: ${body}`;
  });
  return makeZip([{ name: "_chat.txt", data: lines.join("\n") + "\n" }, ...files]);
}

const f = (key: string, question: string, type: QuestionField["type"], units: string[] = []): QuestionField => ({
  key,
  question,
  type,
  optional: false,
  min: type === "scale" ? 1 : null,
  max: type === "scale" ? 10 : null,
  units,
});
/** Header times moved by `seconds`, photo names kept (as WhatsApp keeps them). Times stay inside one hour and day. */
const shift = (msgs: readonly Msg[], seconds: number): Msg[] =>
  msgs.map((m) => {
    const [, h, min, sec, ampm] = m.time.match(/^(\d+):(\d\d):(\d\d) (AM|PM)$/)!;
    const total = Number(min) * 60 + Number(sec) + seconds;
    const time = `${h}:${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")} ${ampm}`;
    return { ...m, time, fileTime: m.fileTime ?? m.time };
  });

const TEMPLATE = [f("w", "Weight", "number", ["lb"]), f("s", "Sleep", "scale"), f("n", "Notes", "text")];
const q = (weight: string) => `Weight: ${weight} lb\nSleep: 7\nNotes: tired legs`;

describe("importExport", () => {
  const pg = testPg();
  const db = drizzle(pg, { schema });
  let base = "";
  let store: DiskPhotoStore;
  const img: Buffer[] = [];
  const ids: Record<string, string> = {};
  const now = new Date("2026-11-03T12:00:00Z");

  const run = (zip: Uint8Array, exportedAt?: Date, photoStore: PhotoStore = store) =>
    importExport(db, photoStore, zip, { source: "drive-file-test", exportedAt, now });
  const addClient = async (name: string) => {
    const [c] = await db.insert(schema.clients).values({ displayName: name, whatsappName: name, timezone: "America/New_York" }).returning();
    await db.insert(schema.checkinSchedules).values({ clientId: c.id, effectiveFrom: "2026-10-01", days: [1], mainWeekday: 1 });
    return c.id;
  };
  const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
  const messagesOf = (clientId: string) =>
    db.select().from(schema.checkinMessages).where(eq(schema.checkinMessages.clientId, clientId)).orderBy(asc(schema.checkinMessages.sentAt));
  const checkinsOf = (clientId: string) =>
    db.select().from(schema.checkins).where(eq(schema.checkins.clientId, clientId)).orderBy(asc(schema.checkins.receivedAt));
  const coveredUntil = async (clientId: string) =>
    (await db.select().from(schema.clients).where(eq(schema.clients.id, clientId)))[0].exportCoveredUntil;
  const count = async (table: typeof schema.photos | typeof schema.checkinImports | typeof schema.checkinMessages) =>
    (await db.select().from(table)).length;

  beforeAll(async () => {
    await applyMigrations((s) => pg.exec(s));
    base = await mkdtemp(path.join(tmpdir(), "checkin-import-test-"));
    store = await openDiskPhotoStore(path.join(base, "photos"));
    for (let i = 0; i < 21; i++) {
      img.push(await sharp({ create: { width: 40, height: 30, channels: 3, background: { r: i * 20, g: 90, b: 240 - i * 15 } } }).jpeg().toBuffer());
    }
    for (const [key, name, startDate] of [
      ["riley", "Riley Example", "2026-10-05"],
      ["alex", "Alex Sample", null],
      ["sam", "Sam Placeholder", null],
    ] as const) {
      const [c] = await db
        .insert(schema.clients)
        .values({ displayName: name, whatsappName: name, timezone: "America/New_York", startDate })
        .returning();
      ids[key] = c.id;
      // Mondays.
      await db.insert(schema.checkinSchedules).values({ clientId: c.id, effectiveFrom: "2026-10-01", days: [1], mainWeekday: 1 });
    }
    const t = await saveTemplate(db, null, { name: "Standard", fields: TEMPLATE });
    if (!t.ok) throw new Error(t.message);
    ids.template = t.templateId;
    await assignTemplate(db, ids.riley, t.templateId);
  });

  afterAll(async () => {
    await rm(base, { recursive: true, force: true });
  });

  // Riley's first export: two Monday check-ins and an off-day photo.
  const rileyFirst = (): Msg[] => [
    { date: "10/12/26", time: "8:00:00 AM", sender: "Riley Example", photo: img[0] },
    { date: "10/12/26", time: "8:00:30 AM", sender: "Riley Example", photo: img[1] },
    { date: "10/12/26", time: "8:05:00 AM", sender: "Riley Example", body: q("180.4") },
    { date: "10/12/26", time: "9:00:00 AM", sender: COACH, body: "Thanks, looks good" },
    { date: "10/14/26", time: "6:00:00 PM", sender: "Riley Example", photo: img[2] },
    { date: "10/19/26", time: "9:00:00 AM", sender: "Riley Example", photo: img[3] },
    { date: "10/19/26", time: "9:01:00 AM", sender: "Riley Example", photo: img[4] },
    { date: "10/19/26", time: "9:10:00 AM", sender: "Riley Example", body: q("180.0") },
  ];

  // Riley's later export: the week-3 questionnaire edited, a photo added to week 3, and week 4.
  const rileyLater = (): Msg[] => [
    ...rileyFirst().slice(0, 7),
    { date: "10/19/26", time: "9:10:00 AM", sender: "Riley Example", body: `${q("179.8")} ${LRM}<This message was edited>` },
    { date: "10/19/26", time: "9:30:00 AM", sender: "Riley Example", photo: img[5] },
    { date: "10/26/26", time: "8:00:00 AM", sender: "Riley Example", photo: img[6] },
  ];

  it("fails without settings, recording a failed import", async () => {
    const r = await run(exportZip(rileyFirst()));
    expect(r).toMatchObject({ status: "failed", clientId: null, error: "Set the phone time zone and your WhatsApp name first" });
    const [row] = await db.select().from(schema.checkinImports).where(eq(schema.checkinImports.id, r.importId));
    expect(row.status).toBe("failed");
    expect(await count(schema.checkinMessages)).toBe(0);
  });

  it("validates and saves the settings, auditing without the names", async () => {
    expect(await setImportSettings(db, { phoneTimeZone: "Mars/Olympus", dateOrder: "MDY", coachNames: [""] })).toMatchObject({
      ok: false,
      errors: { phoneTimeZone: expect.any(String), coachNames: expect.any(String) },
    });
    expect(await setImportSettings(db, { phoneTimeZone: "America/New_York", dateOrder: "MDY", coachNames: [` ${COACH} `] })).toEqual({ ok: true });
    expect(await getImportSettings(db)).toEqual({ phoneTimeZone: "America/New_York", dateOrder: "MDY", coachNames: [COACH] });
    const [audit] = await db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "checkin_import.settings"));
    expect(JSON.stringify(audit.meta)).not.toContain(COACH);
  });

  it("fails on a non-zip, a zip without chat text, and text that is not an export", async () => {
    const results = [
      await run(Buffer.from("not a zip at all")),
      await run(makeZip([{ name: "photo.jpg", data: img[0] }])),
      await run(makeZip([{ name: "_chat.txt", data: "hello there\n" }])),
    ];
    expect(results.map((r) => r.status)).toEqual(["failed", "failed", "failed"]);
    expect(results.map((r) => r.error)).toEqual([
      "Not a zip file",
      "The zip has no chat text file",
      expect.stringContaining("Not a WhatsApp chat export"),
    ]);
    expect(await count(schema.checkinMessages)).toBe(0);
  });

  it("imports check-ins with ordered photos, a filled questionnaire, a tray item, week numbers and covered-until", async () => {
    const exportedAt = new Date("2026-10-20T15:00:00Z");
    const r = await run(exportZip(rileyFirst()), exportedAt);
    expect(r.status).toBe("imported");
    expect(r.clientId).toBe(ids.riley);
    expect(r.counts).toEqual({ messagesNew: 7, messagesUpdated: 0, photosStored: 5, smallCopiesSkipped: 0, checkinsNew: 2, trayNew: 1, photoProblems: 0 });
    expect(r.review).toContainEqual({ kind: "tray", count: 1 });

    const cs = await checkinsOf(ids.riley);
    expect(cs.map((c) => [c.dueDate, c.week, c.source])).toEqual([
      ["2026-10-12", 2, "import"],
      ["2026-10-19", 3, "import"],
    ]);
    expect(cs[0].receivedAt.toISOString()).toBe("2026-10-12T12:00:00.000Z");
    expect(cs[0].lastAt!.toISOString()).toBe("2026-10-12T12:00:30.000Z");
    expect(cs[0].body).toBe(q("180.4"));

    const ms = await messagesOf(ids.riley);
    const inFirst = ms.filter((m) => m.checkinId === cs[0].id).sort((a, b) => a.position! - b.position!);
    expect(inFirst.map((m) => [m.kind, m.position])).toEqual([
      ["photo", 1],
      ["photo", 2],
      ["questionnaire", 3],
    ]);
    expect(inFirst.every((m) => m.placedBy === "import")).toBe(true);
    expect(inFirst[0].photoSha256).toMatch(/^[0-9a-f]{64}$/);
    const filled = inFirst[2].fields as FillResult;
    expect(filled.matched).toBe(3);
    expect(filled.fields.map((x) => x.value)).toEqual([180.4, 7, "tired legs"]);
    expect(inFirst[2].questionnaireVersionId).toBe((await getLatestVersion(db, ids.template))!.versionId);

    const tray = ms.filter((m) => m.checkinId === null);
    expect(tray.map((m) => [m.kind, m.trayReason, m.trayState])).toEqual([["photo", "off_day", "held"]]);

    expect(await coveredUntil(ids.riley)).toEqual(exportedAt);
    const [audit] = await db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "checkin.import"));
    expect(audit.entityId).toBe(ids.riley);
    expect(audit.meta).toEqual({ importId: r.importId, ...r.counts, smallCopies: [] });
  });

  it("re-importing the same zip only adds an import row", async () => {
    const before = [await count(schema.checkinMessages), await count(schema.photos), (await checkinsOf(ids.riley)).length];
    const covered = await coveredUntil(ids.riley);
    const r = await run(exportZip(rileyFirst()));
    expect(r.status).toBe("imported");
    expect(r.counts).toEqual({ messagesNew: 0, messagesUpdated: 0, photosStored: 0, smallCopiesSkipped: 0, checkinsNew: 0, trayNew: 0, photoProblems: 0 });
    expect([await count(schema.checkinMessages), await count(schema.photos), (await checkinsOf(ids.riley)).length]).toEqual(before);
    expect(await coveredUntil(ids.riley)).toEqual(covered);
  });

  it("rewrites a stored photo that went missing on disk from the next export", async () => {
    const [m] = await messagesOf(ids.riley);
    const [p] = await db.select().from(schema.photos).where(eq(schema.photos.sha256, m.photoSha256!));
    await rm(path.join(store.root, p.sha256.slice(0, 2), `${p.sha256}.view.jpg`));
    expect((await store.verify(p)).ok).toBe(false);
    const r = await run(exportZip(rileyFirst()));
    expect(r.status).toBe("imported");
    expect((await store.verify(p)).ok).toBe(true);
  });

  it("a later export updates edited text with the stored template version, appends photos, and keeps every placement", async () => {
    const cs = await checkinsOf(ids.riley);
    const ms = await messagesOf(ids.riley);
    const [offDay] = ms.filter((m) => m.checkinId === null);
    const secondPhoto = ms.find((m) => m.checkinId === cs[1].id && m.position === 2)!;
    const secondQ = ms.find((m) => m.checkinId === cs[1].id && m.kind === "questionnaire")!;
    // The coach attaches the off-day photo to week 2, takes a photo out of week 3, and types a weight.
    await db
      .update(schema.checkinMessages)
      .set({ checkinId: cs[0].id, position: 4, placedBy: "coach", trayState: "attached" })
      .where(eq(schema.checkinMessages.id, offDay.id));
    await db
      .update(schema.checkinMessages)
      .set({ checkinId: null, position: null, placedBy: "coach", trayState: "held", trayReason: "off_day" })
      .where(eq(schema.checkinMessages.id, secondPhoto.id));
    await db.update(schema.checkinMessages).set({ coachFields: { w: 181 } }).where(eq(schema.checkinMessages.id, secondQ.id));
    // The template gains a question (version 2) after week 3 was filled with version 1.
    await saveTemplate(db, ids.template, { name: "Standard", fields: [...TEMPLATE, f("st", "Steps", "number")] });

    const exportedAt = new Date("2026-10-27T12:00:00Z");
    const r = await run(exportZip(rileyLater(), 101), exportedAt);
    expect(r.counts).toEqual({ messagesNew: 2, messagesUpdated: 1, photosStored: 2, smallCopiesSkipped: 0, checkinsNew: 1, trayNew: 0, photoProblems: 0 });

    const after = await messagesOf(ids.riley);
    const byId = new Map(after.map((m) => [m.id, m]));
    expect(byId.get(offDay.id)).toMatchObject({ checkinId: cs[0].id, placedBy: "coach", trayState: "attached" });
    expect(byId.get(secondPhoto.id)).toMatchObject({ checkinId: null, placedBy: "coach" });

    const q2 = byId.get(secondQ.id)!;
    expect(q2.text).toBe(q("179.8"));
    expect(q2.edited).toBe(true);
    expect(q2.coachFields).toEqual({ w: 181 });
    expect(q2.questionnaireVersionId).toBe(secondQ.questionnaireVersionId);
    const refilled = q2.fields as FillResult;
    expect(refilled.fields.map((x) => x.key)).toEqual(["w", "s", "n"]);
    expect(refilled.fields[0].value).toBe(179.8);

    const week3 = after.filter((m) => m.checkinId === cs[1].id).sort((a, b) => a.position! - b.position!);
    expect(week3.map((m) => [m.kind, m.position])).toEqual([
      ["photo", 1],
      ["questionnaire", 3],
      ["photo", 4],
    ]);
    const cs2 = await checkinsOf(ids.riley);
    expect(cs2[1].lastAt!.toISOString()).toBe("2026-10-19T13:30:00.000Z");
    expect(cs2[1].body).toBe(q("179.8"));
    expect(cs2.map((c) => [c.dueDate, c.week])).toEqual([
      ["2026-10-12", 2],
      ["2026-10-19", 3],
      ["2026-10-26", 4],
    ]);
    expect(await coveredUntil(ids.riley)).toEqual(exportedAt);
  });

  it("an older export never moves covered-until back or undoes an edit", async () => {
    const before = await coveredUntil(ids.riley);
    const r = await run(exportZip(rileyFirst()));
    expect(r.status).toBe("imported");
    expect(r.counts).toMatchObject({ messagesNew: 0, messagesUpdated: 0 });
    expect(await coveredUntil(ids.riley)).toEqual(before);
    const edited = (await messagesOf(ids.riley)).find((m) => m.kind === "questionnaire" && m.text.startsWith("Weight: 179.8"));
    expect(edited).toMatchObject({ text: q("179.8"), edited: true });
  });

  it("lists a damaged stored photo the export lacks, imports anyway, and repairs it from a later export", async () => {
    const [m] = await messagesOf(ids.riley);
    const [p] = await db.select().from(schema.photos).where(eq(schema.photos.sha256, m.photoSha256!));
    await rm(path.join(store.root, p.sha256.slice(0, 2), `${p.sha256}.jpg`));
    const withoutFile = rileyFirst().map((x, i) => (i === 0 ? { ...x, notInZip: true } : x));
    const r = await run(exportZip(withoutFile));
    expect(r.status).toBe("imported");
    expect(r.review).toContainEqual({ kind: "stored_photo_damaged", fingerprint: m.fingerprint, sha256: p.sha256 });
    expect((await store.verify(p)).ok).toBe(false);

    const again = await run(exportZip(rileyFirst()));
    expect(again.status).toBe("imported");
    expect(again.review.some((x) => x.kind === "stored_photo_damaged")).toBe(false);
    expect((await store.verify(p)).ok).toBe(true);
  });

  it("fails without writing rows when a newly stored photo fails its check", async () => {
    const newPhoto = img[12];
    const failing: PhotoStore = {
      ...store,
      verify: async (ref) => (ref.sha256 === sha(newPhoto) ? { ok: false, problem: "forced" } : store.verify(ref)),
    };
    const before = [await count(schema.checkinMessages), await count(schema.photos), (await checkinsOf(ids.riley)).length];
    const r = await run(
      exportZip([...rileyLater(), { date: "11/2/26", time: "8:00:00 AM", sender: "Riley Example", photo: newPhoto }], 200),
      undefined,
      failing,
    );
    expect(r).toMatchObject({ status: "failed", clientId: ids.riley, error: expect.stringContaining("forced") });
    expect([await count(schema.checkinMessages), await count(schema.photos), (await checkinsOf(ids.riley)).length]).toEqual(before);
  });

  it("asks for the client when no WhatsApp name matches, or several do, and stores nothing", async () => {
    const photosBefore = await count(schema.photos);
    const unknown = await run(
      exportZip([
        { date: "10/12/26", time: "8:00:00 AM", sender: "Unknown Person", photo: img[7] },
        { date: "10/12/26", time: "8:10:00 AM", sender: COACH, body: "Who is this?" },
      ]),
    );
    expect(unknown).toMatchObject({ status: "needs_client", clientId: null });
    expect(unknown.review).toEqual([{ kind: "client_not_matched", senders: ["Unknown Person"], clientIds: [] }]);

    const several = await run(
      exportZip([
        { date: "10/12/26", time: "8:00:00 AM", sender: "Riley Example", photo: img[7] },
        { date: "10/12/26", time: "8:01:00 AM", sender: "alex  sample", body: "hi" },
      ]),
    );
    expect(several.status).toBe("needs_client");
    expect(several.review).toEqual([
      { kind: "client_not_matched", senders: ["Riley Example", "alex  sample"], clientIds: expect.arrayContaining([ids.riley, ids.alex]) },
    ]);
    expect(await count(schema.photos)).toBe(photosBefore);
  });

  it("flags a photo missing from the zip and a damaged one, imports the rest, and fills the missing one later", async () => {
    const msgs = (missing: boolean): Msg[] => [
      { date: "10/12/26", time: "7:00:00 AM", sender: "Alex Sample", photo: img[8] },
      { date: "10/12/26", time: "7:01:00 AM", sender: "Alex Sample", photo: img[9], notInZip: missing },
      { date: "10/12/26", time: "7:02:00 AM", sender: "Alex Sample", photo: Buffer.from("this is not an image") },
      { date: "10/19/26", time: "7:00:00 AM", sender: "Alex Sample", photo: img[10] },
    ];
    const r = await run(exportZip(msgs(true)));
    expect(r.status).toBe("imported");
    expect(r.counts).toMatchObject({ messagesNew: 4, photosStored: 2, photoProblems: 2, checkinsNew: 2 });
    const problems = r.review.filter((x) => x.kind === "photo_problem");
    expect(problems.map((p) => p.problem)).toEqual(["missing_from_zip", "not a readable image"]);

    const ms = await messagesOf(ids.alex);
    expect(ms.map((m) => [m.photoSha256 !== null, m.photoProblem])).toEqual([
      [true, null],
      [false, "missing_from_zip"],
      [false, "not a readable image"],
      [true, null],
    ]);
    // No start date: weeks count from the first imported check-in.
    expect((await checkinsOf(ids.alex)).map((c) => c.week)).toEqual([1, 2]);

    const again = await run(exportZip(msgs(false), 50));
    expect(again.counts).toMatchObject({ messagesNew: 0, messagesUpdated: 1, photosStored: 1, photoProblems: 1 });
    const [, filled] = await messagesOf(ids.alex);
    expect(filled.photoSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(filled.photoProblem).toBeNull();
  });

  it("refuses an overlapping export that shares no message with the stored ones (wrong phone zone)", async () => {
    const before = await count(schema.checkinMessages);
    await setImportSettings(db, { phoneTimeZone: "America/Chicago", dateOrder: "MDY", coachNames: [COACH] });
    const r = await run(exportZip([{ date: "10/12/26", time: "7:00:00 AM", sender: "Alex Sample", photo: img[8] }]));
    await setImportSettings(db, { phoneTimeZone: "America/New_York", dateOrder: "MDY", coachNames: [COACH] });
    expect(r).toMatchObject({
      status: "failed",
      error: "Nothing in this export matches the previous import; check the phone time zone and the client's WhatsApp name.",
    });
    expect(await count(schema.checkinMessages)).toBe(before);
  });

  it("matches an export whose header times read a second off from the imported one, and no more", async () => {
    const id = await addClient("Quinn Shift");
    await assignTemplate(db, id, ids.template);
    const pics = await Promise.all(
      [0, 1, 2].map((i) => sharp({ create: { width: 40, height: 30, channels: 3, background: { r: 200, g: 30 + i * 60, b: 60 } } }).jpeg().toBuffer()),
    );
    const a: Msg[] = [
      { date: "10/12/26", time: "8:00:30 AM", sender: "Quinn Shift", photo: pics[0], caption: q("182") },
      { date: "10/12/26", time: "8:00:31 AM", sender: "Quinn Shift", photo: pics[2] },
      { date: "10/12/26", time: "8:30:00 AM", sender: COACH, body: "Thanks" },
    ];
    const first = await run(exportZip(a));
    expect(first).toMatchObject({ status: "imported", counts: { messagesNew: 3, checkinsNew: 1 } });
    const before = await messagesOf(id);
    expect(before.map((m) => m.kind)).toContain("questionnaire");

    const newer: Msg = { date: "10/19/26", time: "9:00:10 AM", sender: "Quinn Shift", photo: pics[1] };
    const b = await run(exportZip([...shift(a, -1), newer], 7));
    expect(b).toMatchObject({ status: "imported", counts: { messagesNew: 1, messagesUpdated: 0, photosStored: 1, checkinsNew: 1 } });
    const after = await messagesOf(id);
    expect(after).toHaveLength(before.length + 1);
    expect(after.slice(0, before.length)).toEqual(before);
    expect(new Set(after.map((m) => m.photoSha256).filter(Boolean)).size).toBe(3);
    expect(await checkinsOf(id)).toHaveLength(2);

    // Overlapping the stored messages, so sharing none is refused.
    const two = await run(exportZip(shift([...a, newer], -2)));
    expect(two).toMatchObject({ status: "failed", error: expect.stringContaining("Nothing in this export matches") });
    expect(await messagesOf(id)).toHaveLength(after.length);
  });

  it("accepts an older export that lies wholly before the stored messages (e.g. after a phone restore)", async () => {
    const id = await addClient("Jordan Restore");
    expect((await run(exportZip([{ date: "10/26/26", time: "8:00:00 AM", sender: "Jordan Restore", photo: img[18] }]))).status).toBe("imported");
    const older = await run(exportZip([{ date: "10/12/26", time: "8:00:00 AM", sender: "Jordan Restore", photo: img[19] }]));
    expect(older).toMatchObject({ status: "imported", counts: { messagesNew: 1, checkinsNew: 1 } });
    expect(await checkinsOf(id)).toHaveLength(2);
  });

  it("records a failed import when the photo store cannot write (not a bad photo), and writes no rows", async () => {
    const id = await addClient("Morgan Disk");
    const before = { messages: await count(schema.checkinMessages), photos: await count(schema.photos) };
    const broken: PhotoStore = {
      ...store,
      put: async () => {
        throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
      },
    };
    const r = await run(exportZip([{ date: "10/12/26", time: "8:00:00 AM", sender: "Morgan Disk", photo: img[14] }]), undefined, broken);
    expect(r).toMatchObject({ status: "failed", clientId: id, error: "Writing photos to the photo store failed (ENOSPC); nothing was imported" });
    expect({ messages: await count(schema.checkinMessages), photos: await count(schema.photos) }).toEqual(before);
    expect(await checkinsOf(id)).toHaveLength(0);
  });

  it("stores a zip file once however many messages name it", async () => {
    const id = await addClient("Quinn Repeat");
    const photo = await sharp({ create: { width: 40, height: 30, channels: 3, background: { r: 7, g: 77, b: 177 } } }).jpeg().toBuffer();
    const name = "00000001-PHOTO-2026-10-12-08-00-00.jpg";
    // A crafted export: many header lines, each a second apart, all naming the one file in the zip.
    const lines = Array.from({ length: 200 }, (_, i) => `[10/12/26, 8:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}${NNBSP}AM] Quinn Repeat: ${LRM}<attached: ${name}>`);
    let puts = 0;
    const counting: PhotoStore = { ...store, put: async (bytes) => (puts++, store.put(bytes)) };
    const r = await run(makeZip([{ name: "_chat.txt", data: lines.join("\n") + "\n" }, { name, data: photo, method: 0 }]), undefined, counting);
    expect(r).toMatchObject({ status: "imported", counts: { messagesNew: 200, photosStored: 1, photoProblems: 0 } });
    expect(puts).toBe(1);
    expect(new Set((await messagesOf(id)).map((m) => m.photoSha256))).toEqual(new Set([sha(photo)]));
  });

  it("imports more messages than one database statement can hold", async () => {
    const id = await addClient("Reese Archive");
    const photo = await sharp({ create: { width: 40, height: 30, channels: 3, background: { r: 17, g: 87, b: 7 } } }).jpeg().toBuffer();
    const name = "00000001-PHOTO-2026-10-13-08-00-00.jpg";
    // A Tuesday, so every photo goes to the holding tray in one go: Postgres takes at most 65,535 values a statement.
    const two = (n: number) => String(n).padStart(2, "0");
    const lines = Array.from({ length: 4_000 }, (_, i) => `[10/13/26, ${8 + Math.floor(i / 3600)}:${two(Math.floor(i / 60) % 60)}:${two(i % 60)}${NNBSP}AM] Reese Archive: ${LRM}<attached: ${name}>`);
    const r = await run(makeZip([{ name: "_chat.txt", data: lines.join("\n") + "\n" }, { name, data: photo, method: 0 }]));
    expect(r).toMatchObject({ status: "imported", counts: { messagesNew: 4_000, trayNew: 4_000, photosStored: 1 } });
    const ms = await messagesOf(id);
    expect(ms).toHaveLength(4_000);
    expect(ms.every((m) => m.checkinId === null && m.trayReason === "off_day" && m.trayState === "held")).toBe(true);
  });

  it("numbers a check-in's messages 1 to n in send order when they are written in several parts", async () => {
    const id = await addClient("Reese Volume");
    const photo = await sharp({ create: { width: 40, height: 30, channels: 3, background: { r: 17, g: 87, b: 107 } } }).jpeg().toBuffer();
    const name = "00000001-PHOTO-2026-10-12-08-00-00.jpg";
    // A Monday, one photo a second, so all of them are one check-in.
    const two = (n: number) => String(n).padStart(2, "0");
    const lines = Array.from({ length: 2_300 }, (_, i) => `[10/12/26, 8:${two(Math.floor(i / 60))}:${two(i % 60)}${NNBSP}AM] Reese Volume: ${LRM}<attached: ${name}>`);
    const r = await run(makeZip([{ name: "_chat.txt", data: lines.join("\n") + "\n" }, { name, data: photo, method: 0 }]));
    expect(r).toMatchObject({ status: "imported", counts: { checkinsNew: 1, messagesNew: 2_300, trayNew: 0 } });
    const [c] = await checkinsOf(id);
    const ms = await messagesOf(id); // by time sent
    expect(ms.every((m) => m.checkinId === c.id)).toBe(true);
    expect(ms.map((m) => m.position)).toEqual(Array.from({ length: 2_300 }, (_, i) => i + 1));
  });

  it("records a failed import, with a reason the coach is shown, for an export past a limit", async () => {
    const lines = Array.from({ length: 1_001 }, (_, i) => `[10/12/26, 8:00:00${NNBSP}AM] Fake Sender ${i}: x`);
    const r = await run(makeZip([{ name: "_chat.txt", data: lines.join("\n") + "\n" }]));
    expect(r).toMatchObject({ status: "failed", clientId: null, error: "The export has more than 1,000 senders, so it is not one client's chat" });
    const [row] = await db.select().from(schema.checkinImports).where(eq(schema.checkinImports.id, r.importId));
    expect(row.status).toBe("failed");
  });

  it("records a failed import when the client is deleted mid-import", async () => {
    const id = await addClient("Casey Gone");
    const deleting: PhotoStore = {
      ...store,
      put: async (bytes) => {
        const p = await store.put(bytes);
        await db.delete(schema.clients).where(eq(schema.clients.id, id));
        return p;
      },
    };
    const r = await run(exportZip([{ date: "10/12/26", time: "8:00:00 AM", sender: "Casey Gone", photo: img[13] }]), undefined, deleting);
    expect(r).toMatchObject({ status: "failed", clientId: null, error: "That client no longer exists." });
  });

  it("records a failed import when the transaction throws, and writes none of its rows", async () => {
    const id = await addClient("Drew Error");
    const bad: PhotoStore = { ...store, put: async (bytes) => ({ ...(await store.put(bytes)), method: "bogus" as "lossless" }) };
    const r = await run(exportZip([{ date: "10/12/26", time: "8:00:00 AM", sender: "Drew Error", photo: img[14] }]), undefined, bad);
    expect(r).toMatchObject({ status: "failed", clientId: id, error: expect.stringMatching(/^Saving the import failed/) });
    expect(await messagesOf(id)).toEqual([]);
    expect(await checkinsOf(id)).toEqual([]);
  });

  it("keeps new messages in their own day when the coach moved one, reopens it, and leaves manual check-ins alone", async () => {
    const id = await addClient("Jamie Fiction");
    const [manual] = await db
      .insert(schema.checkins)
      .values({ clientId: id, receivedAt: new Date("2026-10-05T14:00:00Z"), week: 1, body: "hand typed" })
      .returning();
    const first: Msg[] = [
      { date: "10/12/26", time: "8:00:00 AM", sender: "Jamie Fiction", photo: img[15] },
      { date: "10/12/26", time: "8:05:00 AM", sender: "Jamie Fiction", body: q("181") },
      { date: "10/19/26", time: "8:00:00 AM", sender: "Jamie Fiction", photo: img[16] },
    ];
    const r = await run(exportZip(first), new Date("2027-01-01T00:00:00Z"));
    // No template: the questionnaire-like text is not kept, and the review says why.
    expect(r.review).toContainEqual({ kind: "no_template" });
    expect(r.counts.messagesNew).toBe(2);
    // No start date: weeks count from the earliest check-in of any kind (the manual one on 5 Oct).
    const cs = await checkinsOf(id);
    expect(cs.map((c) => [c.source, c.week])).toEqual([
      ["manual", 1],
      ["import", 2],
      ["import", 3],
    ]);
    // A future export time is clamped to now.
    expect(await coveredUntil(id)).toEqual(now);
    const [imp] = await db.select().from(schema.checkinImports).where(eq(schema.checkinImports.id, r.importId));
    expect(imp.coveredUntil).toEqual(now);

    await refreshCheckins(db, [manual.id]);
    expect((await checkinsOf(id))[0].body).toBe("hand typed");

    // The coach moves the 19 Oct photo into 12 Oct, reviews both, and assigns a template.
    const [, oct19] = (await messagesOf(id)).filter((m) => m.kind === "photo");
    await db
      .update(schema.checkinMessages)
      .set({ checkinId: cs[1].id, position: 2, placedBy: "coach" })
      .where(eq(schema.checkinMessages.id, oct19.id));
    await db.update(schema.checkins).set({ reviewedAt: now }).where(eq(schema.checkins.clientId, id));
    await assignTemplate(db, id, ids.template);

    const later: Msg[] = [
      first[0],
      first[2],
      { date: "10/19/26", time: "8:30:00 AM", sender: "Jamie Fiction", photo: img[17] },
      { date: "10/19/26", time: "8:35:00 AM", sender: "Jamie Fiction", body: q("180") },
    ];
    const r2 = await run(exportZip(later, 30));
    expect(r2.counts).toMatchObject({ messagesNew: 2, checkinsNew: 0 });
    const ms = await messagesOf(id);
    expect(ms.find((m) => m.id === oct19.id)?.checkinId).toBe(cs[1].id);
    const inOct19 = ms.filter((m) => m.checkinId === cs[2].id).sort((a, b) => a.position! - b.position!);
    expect(inOct19.map((m) => [m.kind, m.position])).toEqual([
      ["photo", 1],
      ["questionnaire", 2],
    ]);
    const after = await checkinsOf(id);
    expect(after[1].reviewedAt).toEqual(now);
    expect(after[2].reviewedAt).toBeNull();
    expect(after[2].firstAt!.toISOString()).toBe("2026-10-19T12:30:00.000Z");
    expect(after[2].body).toBe(q("180"));
  });

  it("stores only the full photo of an HD pair, and a re-import adds nothing", async () => {
    const id = await addClient("Harper Fiction");
    const block = async (width: number, height: number) => {
      const cells = Buffer.from(Array.from({ length: 64 }, (_, i) => 64 + (i * 67) % 128));
      return sharp(cells, { raw: { width: 8, height: 8, channels: 1 } }).resize(width, height, { kernel: "cubic", fit: "fill" }).jpeg().toBuffer();
    };
    const small = await block(768, 1024);
    const full = await block(1536, 2048);
    const zip = exportZip([
      { date: "10/5/26", time: "9:00:00 AM", sender: "Harper Fiction", photo: small },
      { date: "10/5/26", time: "9:00:01 AM", sender: "Harper Fiction", photo: full },
    ]);
    const first = await run(zip);
    expect(first.status).toBe("imported");
    expect(first.counts).toMatchObject({ smallCopiesSkipped: 1, messagesNew: 1, checkinsNew: 1 });
    expect((await messagesOf(id)).map((m) => m.photoSha256)).toEqual([sha(full)]);
    expect((await db.select().from(schema.photos).where(eq(schema.photos.sha256, sha(small)))).length).toBe(0);
    const [stored] = await messagesOf(id);
    expect((await checkinsOf(id))[0].key).toBe(stored.fingerprint);
    const audits = await db.select().from(schema.auditLog).where(eq(schema.auditLog.entityId, id));
    expect(audits.find((a) => a.action === "checkin.import")?.meta).toMatchObject({ smallCopies: [{ line: 1, difference: expect.any(Number) }] });

    const again = await run(zip);
    expect(again.counts).toMatchObject({ smallCopiesSkipped: 1, messagesNew: 0, checkinsNew: 0, photosStored: 0 });
  });

  it("matches an HD pair sent in one second when the next export reads a second early", async () => {
    const id = await addClient("Rowan Fiction");
    const block = async (width: number, height: number) => {
      const cells = Buffer.from(Array.from({ length: 64 }, (_, i) => 64 + (i * 53) % 128));
      return sharp(cells, { raw: { width: 8, height: 8, channels: 1 } }).resize(width, height, { kernel: "cubic", fit: "fill" }).jpeg().toBuffer();
    };
    const pair: Msg[] = [
      { date: "10/5/26", time: "9:00:30 AM", sender: "Rowan Fiction", photo: await block(768, 1024) },
      { date: "10/5/26", time: "9:00:30 AM", sender: "Rowan Fiction", photo: await block(1536, 2048) },
    ];
    const first = await run(exportZip(pair));
    expect(first.counts).toMatchObject({ smallCopiesSkipped: 1, messagesNew: 1, checkinsNew: 1 });
    const before = await messagesOf(id);
    const again = await run(exportZip(shift(pair, -1), 9));
    expect(again).toMatchObject({ status: "imported", counts: { smallCopiesSkipped: 1, messagesNew: 0, messagesUpdated: 0, checkinsNew: 0, photosStored: 0 } });
    expect(await messagesOf(id)).toEqual(before);
    expect(await checkinsOf(id)).toHaveLength(1);
  });

  it("keeps a stored questionnaire when a new text arrives a second before it in an unshifted export", async () => {
    const id = await addClient("Ellis Fiction");
    await assignTemplate(db, id, ids.template);
    const a: Msg[] = [
      { date: "10/12/26", time: "8:00:00 AM", sender: "Ellis Fiction", photo: img[20] },
      { date: "10/12/26", time: "8:05:10 AM", sender: "Ellis Fiction", body: q("181") },
    ];
    expect((await run(exportZip(a))).status).toBe("imported");
    const before = await messagesOf(id);
    const checkinsBefore = await checkinsOf(id);
    const b: Msg[] = [a[0], { date: "10/12/26", time: "8:05:09 AM", sender: "Ellis Fiction", body: "here it is" }, a[1]];
    const r = await run(exportZip(b));
    expect(r).toMatchObject({ status: "imported", counts: { messagesUpdated: 0 } });
    const after = await messagesOf(id);
    expect(after.filter((m) => before.some((x) => x.fingerprint === m.fingerprint))).toEqual(before);
    expect(after.filter((m) => m.kind === "questionnaire").map((m) => m.text)).toEqual([q("181")]);
    expect((await checkinsOf(id)).map((c) => c.body)).toEqual(checkinsBefore.map((c) => c.body));
  });

  describe("a questionnaire sent as a photo's caption", () => {
    const shots: Buffer[] = [];
    const withTemplate = async (name: string) => {
      const id = await addClient(name);
      await assignTemplate(db, id, ids.template);
      return id;
    };
    beforeAll(async () => {
      for (let i = 0; i < 24; i++) shots.push(await sharp({ create: { width: 40, height: 30, channels: 3, background: { r: 10 + i * 10, g: 200, b: 10 } } }).jpeg().toBuffer());
    });
    const kinds = (rows: { kind: string }[]) => rows.map((m) => m.kind);

    it("stores one photo and one questionnaire, and a re-import adds nothing", async () => {
      const id = await withTemplate("Casey Fiction");
      const zip = exportZip([{ date: "10/5/26", time: "9:00:00 AM", sender: "Casey Fiction", photo: shots[0], caption: q("181") }]);
      const r = await run(zip);
      expect(r.status).toBe("imported");
      expect(r.counts).toMatchObject({ messagesNew: 2, photosStored: 1, checkinsNew: 1, trayNew: 0, photoProblems: 0 });
      const audits = await db.select().from(schema.auditLog).where(eq(schema.auditLog.entityId, id));
      expect(audits.find((a) => a.action === "checkin.import")?.meta).toMatchObject({ messagesNew: 2, photosStored: 1 });

      const ms = await messagesOf(id);
      const [photo, form] = [ms.find((m) => m.kind === "photo")!, ms.find((m) => m.kind === "questionnaire")!];
      expect(kinds(ms).sort()).toEqual(["photo", "questionnaire"]);
      expect(photo.text).toBe(q("181"));
      expect(photo.photoSha256).toBe(sha(shots[0]));
      expect(form).toMatchObject({ text: q("181"), attachmentName: null, photoSha256: null, sentAt: photo.sentAt, checkinId: photo.checkinId });
      expect((form.fields as FillResult).fields.slice(0, 3).map((x) => x.value)).toEqual([181, 7, "tired legs"]);
      expect(sourceFingerprint(form.fingerprint)).toBe(photo.fingerprint);
      const [c] = await checkinsOf(id);
      expect(c.key).toBe(photo.fingerprint);
      expect(c.body).toBe(q("181")); // once, not once per row

      const again = await run(zip);
      expect(again.counts).toMatchObject({ messagesNew: 0, messagesUpdated: 0, photosStored: 0, checkinsNew: 0 });
      expect(await messagesOf(id)).toHaveLength(2);
    });

    it("takes a later edit on both rows and refills the questionnaire, keeping a coach's move", async () => {
      const id = await withTemplate("Devon Fiction");
      const shot = { date: "10/5/26", time: "9:00:00 AM", sender: "Devon Fiction", photo: shots[1] };
      await run(exportZip([{ ...shot, caption: q("182") }]));
      const form = (await messagesOf(id)).find((m) => m.kind === "questionnaire")!;
      await db.update(schema.checkinMessages).set({ placedBy: "coach" }).where(eq(schema.checkinMessages.id, form.id));

      const edited = await run(
        exportZip([
          { ...shot, caption: `${q("183")} ${LRM}<This message was edited>` },
          { date: "10/5/26", time: "10:00:00 AM", sender: COACH, body: "Thanks" },
        ]),
      );
      expect(edited.counts).toMatchObject({ messagesNew: 0, messagesUpdated: 2 });
      const ms = await messagesOf(id);
      expect(ms.map((m) => [m.text, m.edited])).toEqual([
        [q("183"), true],
        [q("183"), true],
      ]);
      const after = ms.find((m) => m.kind === "questionnaire")!;
      expect((after.fields as FillResult).fields[0].value).toBe(183);
      expect(after).toMatchObject({ id: form.id, checkinId: form.checkinId, placedBy: "coach" });
    });

    it("holds an off-day pair in the tray, and the questionnaire attaches like any other", async () => {
      const id = await withTemplate("Emery Fiction");
      await run(exportZip([{ date: "10/5/26", time: "9:00:00 AM", sender: "Emery Fiction", photo: shots[2] }]));
      const r = await run(exportZip([{ date: "10/7/26", time: "9:00:00 AM", sender: "Emery Fiction", photo: shots[3], caption: q("184") }]));
      expect(r.counts).toMatchObject({ messagesNew: 2, trayNew: 2, photosStored: 1, checkinsNew: 0 });
      expect(r.review).toContainEqual({ kind: "tray", count: 2 });
      const { held } = await listTray(db, id);
      expect(held.map((h) => h.kind).sort()).toEqual(["photo", "questionnaire"]);
      const [c] = await checkinsOf(id);
      expect(await attachHeld(db, { clientId: id, messageIds: [held.find((h) => h.kind === "questionnaire")!.id], target: c.id })).toEqual({ ok: true });
      expect((await checkinsOf(id))[0].body).toBe(q("184"));
      expect((await listTray(db, id)).held.map((h) => h.kind)).toEqual(["photo"]);
    });

    it("stays a plain photo for a client without a template", async () => {
      const id = await addClient("Frankie Fiction");
      const r = await run(exportZip([{ date: "10/5/26", time: "9:00:00 AM", sender: "Frankie Fiction", photo: shots[4], caption: q("185") }]));
      expect(r.counts).toMatchObject({ messagesNew: 1, photosStored: 1 });
      expect(kinds(await messagesOf(id))).toEqual(["photo"]);
    });

    it("counts one uncertain time for the pair in needs-review", async () => {
      const id = await withTemplate("Gale Fiction");
      await db.insert(schema.checkinSchedules).values({ clientId: id, effectiveFrom: "2026-10-30", days: [0], mainWeekday: 0 });
      await run(exportZip([{ date: "11/1/26", time: "1:10:00 AM", sender: "Gale Fiction", photo: shots[5], caption: q("186") }]));
      const ms = await messagesOf(id);
      expect(ms.map((m) => m.timeFlag)).toEqual(["repeated_hour", "repeated_hour"]);
      expect(ms.every((m) => m.checkinId !== null)).toBe(true);
      expect((await clientReviews(db, [id])).get(id)?.checkins.map((c) => c.uncertainTimes)).toEqual([1]);
    });

    it("lands on a reviewed stored check-in, reopening it, when the photo was imported before captions were read", async () => {
      const id = await withTemplate("Harley Fiction");
      const zip = exportZip([
        { date: "10/5/26", time: "9:00:00 AM", sender: "Harley Fiction", photo: shots[6], caption: q("187") },
        { date: "10/7/26", time: "9:00:00 AM", sender: "Harley Fiction", photo: shots[7], caption: q("188") },
      ]);
      await run(zip);
      // What the stored rows look like after the old importer: photos only, and no questionnaire in the body.
      await db.delete(schema.checkinMessages).where(eq(schema.checkinMessages.kind, "questionnaire"));
      const [c] = await checkinsOf(id);
      await db.update(schema.checkins).set({ body: "", reviewedAt: now }).where(eq(schema.checkins.id, c.id));
      const trayPhoto = (await messagesOf(id)).find((m) => m.checkinId === null)!;
      await attachHeld(db, { clientId: id, messageIds: [trayPhoto.id], target: c.id });

      const r = await run(zip);
      expect(r.counts).toMatchObject({ messagesNew: 2, trayNew: 1, checkinsNew: 0, photosStored: 0 });
      const [after, ...others] = await checkinsOf(id);
      expect(others).toEqual([]);
      expect(after).toMatchObject({ id: c.id, body: q("187"), reviewedAt: null });
      const ms = await messagesOf(id);
      expect(ms.filter((m) => m.kind === "photo").every((m) => m.checkinId === c.id)).toBe(true);
      expect(ms.find((m) => m.id === trayPhoto.id)?.placedBy).toBe("coach");
      // The coach placed the off-day photo, but its questionnaire is new, so it waits in the tray.
      expect(ms.filter((m) => m.kind === "questionnaire").map((m) => [m.checkinId, m.trayState])).toEqual([
        [c.id, null],
        [null, "held"],
      ]);
    });

    it("refills a stored questionnaire on a re-import when matching has improved, from the stored text", async () => {
      const id = await withTemplate("Indigo Fiction");
      const zip = exportZip([{ date: "10/5/26", time: "9:00:00 AM", sender: "Indigo Fiction", body: q("189") }]);
      await run(zip); // no photo that day: held, still filled
      const [form] = await messagesOf(id);
      const stale = { fields: [], preamble: "", matched: 0 };
      await db.update(schema.checkinMessages).set({ fields: stale, coachFields: { w: { raw: "190", value: 190, unit: "lb" } } }).where(eq(schema.checkinMessages.id, form.id));

      const r = await run(zip);
      expect(r.counts).toMatchObject({ messagesNew: 0, messagesUpdated: 1 });
      const [after] = await messagesOf(id);
      expect((after.fields as FillResult).matched).toBe(3);
      expect(after).toMatchObject({ text: q("189"), coachFields: { w: { raw: "190" } }, textAsOf: form.textAsOf });
      expect((await run(zip)).counts).toMatchObject({ messagesUpdated: 0 });
    });

    const EDITED = `${LRM}<This message was edited>`;
    const form = async (id: string) => (await messagesOf(id)).find((m) => m.kind === "questionnaire")!;
    const coachLater = (time = "10:00:00 AM") => ({ date: "10/5/26", time, sender: COACH, body: "Thanks" });
    const anotherTemplate = async (name: string) => {
      const t = await saveTemplate(db, null, { name, fields: [f("a", "Appetite", "text"), f("m", "Mood", "text"), f("o", "Other", "text")] });
      if (!t.ok) throw new Error(t.message);
      return t.templateId;
    };

    it("follows an edit that stops the caption reading as a questionnaire", async () => {
      const id = await withTemplate("Jesse Fiction");
      const shot = { date: "10/5/26", time: "9:00:00 AM", sender: "Jesse Fiction", photo: shots[8] };
      await run(exportZip([{ ...shot, caption: q("170") }]));
      const r = await run(exportZip([{ ...shot, caption: `Sorry, wrong photo ${EDITED}` }, coachLater()]));
      expect(r.counts).toMatchObject({ messagesNew: 0, messagesUpdated: 2 });
      const stored = await form(id);
      expect(stored).toMatchObject({ text: "Sorry, wrong photo", edited: true, placedBy: "import" });
      expect(stored.checkinId).not.toBeNull();
      expect((stored.fields as FillResult).matched).toBe(0);
      expect((await checkinsOf(id))[0].body).toBe("Sorry, wrong photo");
    });

    it("follows an edit that empties the caption, and keeps it out of the body", async () => {
      const id = await withTemplate("Kai Fiction");
      const shot = { date: "10/5/26", time: "9:00:00 AM", sender: "Kai Fiction", photo: shots[9] };
      const other = { date: "10/5/26", time: "9:30:00 AM", sender: "Kai Fiction", body: q("171") };
      await run(exportZip([{ ...shot, caption: q("172") }, other]));
      const r = await run(exportZip([{ ...shot, caption: EDITED }, other, coachLater()]));
      expect(r.counts).toMatchObject({ messagesNew: 0, messagesUpdated: 2 });
      const ms = await messagesOf(id);
      expect(ms.map((m) => [m.kind, m.text]).slice(2)).toEqual([["questionnaire", q("171")]]);
      expect(ms.slice(0, 2).map((m) => m.text)).toEqual(["", ""]);
      const emptied = ms.slice(0, 2).find((m) => m.kind === "questionnaire")!;
      expect(emptied.edited).toBe(true);
      expect((emptied.fields as FillResult).fields.slice(0, 3).map((x) => x.flag)).toEqual(["missing", "missing", "missing"]);
      expect((await checkinsOf(id))[0].body).toBe(q("171"));
    });

    it("keeps following edits after the client moves to another template, with the version it was filled with", async () => {
      const id = await withTemplate("Lane Fiction");
      const shot = { date: "10/5/26", time: "9:00:00 AM", sender: "Lane Fiction", photo: shots[10] };
      await run(exportZip([{ ...shot, caption: q("173") }]));
      const before = await form(id);
      await assignTemplate(db, id, await anotherTemplate("Move one"));
      const r = await run(exportZip([{ ...shot, caption: `${q("174")} ${EDITED}` }, coachLater()]));
      expect(r.counts).toMatchObject({ messagesNew: 0, messagesUpdated: 2 });
      const after = await form(id);
      expect(after).toMatchObject({ text: q("174"), edited: true, checkinId: before.checkinId, questionnaireVersionId: before.questionnaireVersionId });
      expect((after.fields as FillResult).fields[0].value).toBe(174);
      expect((await checkinsOf(id))[0].body).toBe(q("174"));
    });

    it("refills stale fields after the client moves to another template", async () => {
      const id = await withTemplate("Morgan Fiction");
      const zip = exportZip([{ date: "10/5/26", time: "9:00:00 AM", sender: "Morgan Fiction", photo: shots[11], caption: q("175") }]);
      await run(zip);
      const before = await form(id);
      await db.update(schema.checkinMessages).set({ fields: { fields: [], preamble: "", matched: 0 } }).where(eq(schema.checkinMessages.id, before.id));
      await assignTemplate(db, id, await anotherTemplate("Move two"));
      const r = await run(zip);
      expect(r.counts).toMatchObject({ messagesNew: 0, messagesUpdated: 1 });
      expect(((await form(id)).fields as FillResult).fields[0].value).toBe(175);
    });

    it("keeps following edits after the template is taken away", async () => {
      const id = await withTemplate("Noel Fiction");
      const shot = { date: "10/5/26", time: "9:00:00 AM", sender: "Noel Fiction", photo: shots[12] };
      await run(exportZip([{ ...shot, caption: q("176") }]));
      await assignTemplate(db, id, null);
      const r = await run(exportZip([{ ...shot, caption: `${q("177")} ${EDITED}` }, coachLater()]));
      expect(r.counts).toMatchObject({ messagesNew: 0, messagesUpdated: 2 });
      expect(r.review).toContainEqual({ kind: "no_template" });
      const after = await form(id);
      expect(after.text).toBe(q("177"));
      expect((after.fields as FillResult).fields[0].value).toBe(177);
    });

    it("an older export does not undo an edit to the caption", async () => {
      const id = await withTemplate("Oakley Fiction");
      const shot = { date: "10/5/26", time: "9:00:00 AM", sender: "Oakley Fiction", photo: shots[13] };
      await run(exportZip([{ ...shot, caption: `${q("178")} ${EDITED}` }, coachLater()]));
      const r = await run(exportZip([{ ...shot, caption: q("150") }]));
      expect(r.counts).toMatchObject({ messagesNew: 0, messagesUpdated: 0 });
      expect((await messagesOf(id)).map((m) => [m.text, m.edited])).toEqual([
        [q("178"), true],
        [q("178"), true],
      ]);
    });

    it("an older export gives a new copy the stored photo's newer text, not its own", async () => {
      const id = await withTemplate("Parker Fiction");
      const shot = { date: "10/5/26", time: "9:00:00 AM", sender: "Parker Fiction", photo: shots[14] };
      await run(exportZip([{ ...shot, caption: `${q("179")} ${EDITED}` }, coachLater()]));
      const before = await form(id);
      await db.delete(schema.checkinMessages).where(eq(schema.checkinMessages.id, before.id));

      const r = await run(exportZip([{ ...shot, caption: q("151") }]));
      expect(r.counts).toMatchObject({ messagesNew: 1 });
      const after = await form(id);
      expect(after).toMatchObject({ text: q("179"), edited: true, textAsOf: before.textAsOf });
      expect((after.fields as FillResult).fields[0].value).toBe(179);
      expect((await checkinsOf(id))[0].body).toBe(q("179"));
    });

    it("an older export makes no copy when the caption has since stopped being a questionnaire", async () => {
      const id = await withTemplate("Vesper Fiction");
      const shot = { date: "10/5/26", time: "9:00:00 AM", sender: "Vesper Fiction", photo: shots[14] };
      await run(exportZip([{ ...shot, caption: `Sorry, wrong photo ${EDITED}` }, coachLater()]));
      const [checkin] = await checkinsOf(id);
      await db.update(schema.checkins).set({ reviewedAt: new Date("2026-10-06T12:00:00Z") }).where(eq(schema.checkins.id, checkin.id));

      const r = await run(exportZip([{ ...shot, caption: q("152") }]));
      expect(r.counts).toMatchObject({ messagesNew: 0, trayNew: 0 });
      expect((await messagesOf(id)).map((m) => m.kind)).toEqual(["photo"]);
      expect((await checkinsOf(id))[0].reviewedAt).not.toBeNull();
    });

    it("sends the questionnaire to the tray when its held photo's day has become due, making no check-in", async () => {
      const id = await withTemplate("Quinn Fiction");
      const zip = exportZip([{ date: "10/7/26", time: "9:00:00 AM", sender: "Quinn Fiction", photo: shots[15], caption: q("160") }]);
      await run(zip);
      await db.delete(schema.checkinMessages).where(eq(schema.checkinMessages.id, (await form(id)).id));
      await db.insert(schema.scheduleExceptions).values({ clientId: id, originalDate: "2026-10-05", newDate: "2026-10-07" });

      const r = await run(zip);
      expect(r.counts).toMatchObject({ messagesNew: 1, trayNew: 1, checkinsNew: 0 });
      expect(r.review).toContainEqual({ kind: "tray", count: 1 });
      expect(await checkinsOf(id)).toEqual([]);
      const ms = await messagesOf(id);
      expect(ms.find((m) => m.kind === "photo")).toMatchObject({ checkinId: null, trayState: "held", trayReason: "off_day" });
      expect(ms.find((m) => m.kind === "questionnaire")).toMatchObject({ checkinId: null, trayState: "held", trayReason: "questionnaire_without_photos" });
    });

    it("makes no second check-in when the photo sits in one the coach made", async () => {
      const id = await withTemplate("Reese Fiction");
      const zip = exportZip([{ date: "10/7/26", time: "9:00:00 AM", sender: "Reese Fiction", photo: shots[16], caption: q("161") }]);
      await run(zip);
      await db.delete(schema.checkinMessages).where(eq(schema.checkinMessages.id, (await form(id)).id));
      const [photo] = await messagesOf(id);
      await attachHeld(db, { clientId: id, messageIds: [photo.id], target: "new" });
      await db.insert(schema.scheduleExceptions).values({ clientId: id, originalDate: "2026-10-05", newDate: "2026-10-07" });

      const r = await run(zip);
      expect(r.counts).toMatchObject({ messagesNew: 1, trayNew: 1, checkinsNew: 0 });
      const cs = await checkinsOf(id);
      expect(cs).toHaveLength(1);
      const ms = await messagesOf(id);
      expect(ms.find((m) => m.kind === "photo")).toMatchObject({ checkinId: cs[0].id, trayState: "attached" });
      expect(ms.find((m) => m.kind === "questionnaire")).toMatchObject({ checkinId: null, trayState: "held" });
    });

    it("stores a questionnaire once when an export without media comes before one with media", async () => {
      const id = await withTemplate("Sage Fiction");
      const when = { date: "10/5/26", time: "9:00:00 AM", sender: "Sage Fiction" };
      await run(exportZip([{ ...when, omitted: true, caption: q("162") }]));
      const r = await run(exportZip([{ ...when, photo: shots[17], caption: q("162") }]));
      expect(r.counts).toMatchObject({ messagesNew: 1, photosStored: 1 });
      expect((await messagesOf(id)).map((m) => m.kind).sort()).toEqual(["photo", "questionnaire"]);
    });

    it("stores a questionnaire once when an export without media comes after one with media", async () => {
      const id = await withTemplate("Tatum Fiction");
      const when = { date: "10/5/26", time: "9:00:00 AM", sender: "Tatum Fiction" };
      await run(exportZip([{ ...when, photo: shots[18], caption: q("163") }]));
      const r = await run(exportZip([{ ...when, omitted: true, caption: q("163") }]));
      expect(r.counts).toMatchObject({ messagesNew: 0 });
      expect((await messagesOf(id)).map((m) => m.kind).sort()).toEqual(["photo", "questionnaire"]);
      expect((await checkinsOf(id))[0].body).toBe(q("163"));
    });
  });

  it("an export without media does not move covered-until", async () => {
    const mark = new Date("2026-10-01T00:00:00Z");
    await db.update(schema.clients).set({ exportCoveredUntil: mark }).where(eq(schema.clients.id, ids.sam));
    const r = await run(
      exportZip([
        { date: "10/12/26", time: "8:00:00 AM", sender: "Sam Placeholder", photo: img[11] },
        { date: "10/12/26", time: "8:01:00 AM", sender: "Sam Placeholder", body: `${LRM}image omitted` },
      ]),
      new Date("2026-10-13T00:00:00Z"),
    );
    expect(r.status).toBe("imported");
    expect(r.review).toContainEqual({ kind: "media_omitted", count: 1 });
    expect(await coveredUntil(ids.sam)).toEqual(mark);
    const [row] = await db.select().from(schema.checkinImports).where(eq(schema.checkinImports.id, r.importId));
    expect(row.coveredUntil).toBeNull();
  });
});
