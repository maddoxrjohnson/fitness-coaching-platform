/**
 * Fills a throwaway demo database and photo folder with imported check-ins, so the check-in page can be tried in a
 * browser. Fictional data only: one seeded demo client gets a generated chat export with sharp-made images, across
 * three check-ins, one with flagged answers and a photo missing from the zip. The demo seed itself stays as it is.
 *   PGLITE_DIR=/abs/empty/dir PHOTO_DIR=/abs/private/dir npx tsx scripts/demo-checkin-fixture.ts
 * Then start dev with the same two variables and no DATABASE_URL. Run it once per PGLITE_DIR.
 * The demo refuses corrections and relabels on purpose, so saving is covered by the tests, not by this fixture.
 */
import { PGlite } from "@electric-sql/pglite";
import { and, eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import sharp from "sharp";
import { applyMigrations } from "../src/db/migrate-sql";
import * as schema from "../src/db/schema";
import { seedDemo } from "../src/db/seed-demo";
import { importExport } from "../src/lib/checkins/import";
import { setImportSettings } from "../src/lib/checkins/import-settings";
import { assignTemplate, saveTemplate } from "../src/lib/checkins/questionnaire-store";
import { type ExportLine, makeExportZip } from "../src/lib/checkins/zip-test-helpers";
import { DEMO_NOW } from "../src/lib/demo";
import { openDiskPhotoStore } from "../src/lib/photos/disk-store";

const CLIENT = "Marcus Odell";
const COACH = "Coach Demo";

const QUESTIONS = [
  { key: "weight", question: "Weight", type: "number", optional: false, min: 80, max: 500, units: ["lb", "lbs"] },
  { key: "sleep", question: "Sleep quality", type: "scale", optional: false, min: 1, max: 10, units: [] },
  { key: "diet", question: "Diet adherence", type: "scale", optional: false, min: 1, max: 10, units: [] },
  { key: "wins", question: "Wins this week", type: "text", optional: true, min: null, max: null, units: [] },
] as const;

const answers = (weight: string, sleep: string, wins: string) =>
  `Morning coach, here is this week.\n\nWeight: ${weight}\nSleep quality: ${sleep}\nDiet adherence: 8\nWins this week: ${wins}`;

/** A flat image with its label drawn on, so a wrong pose is easy to see. */
async function image(label: string, hue: number, png = false): Promise<Buffer> {
  const [width, height] = png ? [1200, 900] : [900, 1200];
  const text = `<svg width="${width}" height="${height}"><text x="50%" y="50%" text-anchor="middle" font-family="sans-serif" font-size="72" fill="white">${label}</text></svg>`;
  const base = sharp({ create: { width, height, channels: 3, background: { r: hue, g: 70, b: 200 - hue / 2 } } }).composite([{ input: Buffer.from(text) }]);
  return png ? base.png().toBuffer() : base.jpeg().toBuffer();
}

async function exportLines(): Promise<ExportLine[]> {
  const client = (time: string, date: string, more: Partial<ExportLine>): ExportLine => ({ date, time, sender: CLIENT, ...more });
  return [
    { date: "10/12/26", time: "7:58:00 AM", sender: COACH, body: "Check-in day." },
    client("9:02:10 AM", "10/12/26", { photo: await image("Week 7 front", 40) }),
    client("9:02:30 AM", "10/12/26", { photo: await image("Week 7 side", 60) }),
    client("9:02:50 AM", "10/12/26", { photo: await image("Week 7 back", 80) }),
    client("9:05:00 AM", "10/12/26", { body: answers("191.0 lb", "7", "Hit every session.") }),
    // Week 8: the back photo is stamped earlier than the line before it, and one question is answered twice.
    client("9:10:30 AM", "10/19/26", { photo: await image("Week 8 front", 120) }),
    client("9:10:50 AM", "10/19/26", { photo: await image("Week 8 side", 140) }),
    client("9:10:40 AM", "10/19/26", { photo: await image("Week 8 back", 160) }),
    client("9:12:00 AM", "10/19/26", { body: answers("190.3 lb", "6\nSleep quality: 7", "Steps up.") }),
    // A photo on a day that is not a check-in day goes to the holding tray, and a stranger gets a review item.
    client("6:00:00 PM", "10/22/26", { photo: await image("Off day", 100) }),
    { date: "10/22/26", time: "6:05:00 PM", sender: "Someone Else", body: "Hello." },
    // Week 9: flagged answers, four photos, and one photo that never reached the zip.
    client("9:30:00 AM", "10/26/26", { photo: await image("Week 9 front", 200) }),
    client("9:30:20 AM", "10/26/26", { photo: await image("Week 9 side", 220, true), ext: "png" }),
    client("9:30:40 AM", "10/26/26", { photo: await image("Week 9 back", 240), notInZip: true }),
    client("9:31:00 AM", "10/26/26", { photo: await image("Week 9 extra", 255) }),
    client("9:33:00 AM", "10/26/26", { body: `Morning coach.\n\n   Weight: 18O lb\nDiet adherence: 9\nWins this week:\n\tFirst full week of cardio.\n\tNew squat single.` }),
  ];
}

async function main() {
  const dir = process.env.PGLITE_DIR;
  if (process.env.DATABASE_URL) throw new Error("This fills a demo database; unset DATABASE_URL.");
  if (!dir || !process.env.PHOTO_DIR) throw new Error("Set PGLITE_DIR and PHOTO_DIR to throwaway absolute paths.");

  const pg = new PGlite(dir);
  await applyMigrations((s) => pg.exec(s));
  const db = drizzle(pg, { schema });
  await seedDemo(db);

  const [client] = await db.select({ id: schema.clients.id }).from(schema.clients).where(eq(schema.clients.displayName, CLIENT));
  await db.update(schema.clients).set({ whatsappName: CLIENT }).where(eq(schema.clients.id, client.id));
  await setImportSettings(db, { phoneTimeZone: "America/New_York", dateOrder: "MDY", coachNames: [COACH] });
  const template = await saveTemplate(db, null, { name: "Demo weekly", fields: QUESTIONS.map((q) => ({ ...q, units: [...q.units] })) });
  if (!template.ok) throw new Error(template.message);
  const assigned = await assignTemplate(db, client.id, template.templateId);
  if (!assigned.ok) throw new Error(assigned.message);

  // The imported weeks replace the seed's typed-in ones, keeping their weights, so no week shows twice.
  const weeks = [7, 8, 9];
  const seeded = await db.select().from(schema.checkins).where(and(eq(schema.checkins.clientId, client.id), inArray(schema.checkins.week, weeks)));
  await db.delete(schema.checkins).where(and(eq(schema.checkins.clientId, client.id), inArray(schema.checkins.week, weeks)));

  const zip = makeExportZip(await exportLines());
  const result = await importExport(db, await openDiskPhotoStore(), zip, { source: "demo-fixture", now: DEMO_NOW });
  if (result.status !== "imported") throw new Error(`Import ${result.status}: ${result.error ?? ""}`);
  for (const s of seeded) {
    await db.update(schema.checkins).set({ avgWeightLb: s.avgWeightLb }).where(and(eq(schema.checkins.clientId, client.id), eq(schema.checkins.week, s.week)));
  }
  console.log(`Imported ${result.counts.checkinsNew} check-ins for ${CLIENT}, ${result.counts.photoProblems} photo left out of the zip.`);
  await pg.close();
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
