import { drizzle } from "drizzle-orm/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import * as schema from "../../db/schema";
import { applyMigrations } from "../../db/migrate-sql";
import { testPg } from "../../db/test-pg";
import { getStandardTextDefaults, setStandardTextDefaults } from "./standard-texts-defaults";
import { MASTER_STANDARD_TEXTS } from "./standard-texts-master";
import { blankStandardTexts, type StandardTextsContent } from "./types";
import { EXPECTATION_MAX } from "./validate";

// Made-up texts only.
const NOW = new Date("2026-11-21T15:00:00Z");
const blank = (): StandardTextsContent => {
  const { expectations, disclaimer, trackerNotes, overview, noteLines } = blankStandardTexts();
  return { expectations, disclaimer, trackerNotes, overview, noteLines };
};

let db: ReturnType<typeof drizzle<typeof schema>>;

beforeEach(async () => {
  const pg = testPg();
  await applyMigrations((s) => pg.exec(s));
  db = drizzle(pg, { schema });
});

const audits = async () => (await db.select().from(schema.auditLog)).filter((r) => r.action === "settings.standard_texts");

describe("standard text defaults", () => {
  it("are the blank master's text, as a copy, until any are saved", async () => {
    const got = await getStandardTextDefaults(db);
    expect(got).toEqual(MASTER_STANDARD_TEXTS);
    got.expectations[0] = "changed";
    expect(MASTER_STANDARD_TEXTS.expectations[0]).not.toBe("changed");
  });

  it("stores, reads back and audits only the changed field paths, never the text", async () => {
    const next = structuredClone(MASTER_STANDARD_TEXTS);
    next.expectations[2] = "Test expectation three.";
    next.trackerNotes.log = "Test log line one\r\nTest log line two  ";
    next.noteLines[6] = "Test note line";
    expect(await setStandardTextDefaults(db, next, NOW)).toEqual({ ok: true, changed: true });
    const got = await getStandardTextDefaults(db);
    expect(got).toEqual({ ...next, trackerNotes: { ...next.trackerNotes, log: "Test log line one\nTest log line two" } });

    const [row] = await db.select().from(schema.coachSettings);
    expect(row).toMatchObject({ key: "standard_texts", updatedAt: NOW });
    const [audit] = await audits();
    expect(audit).toMatchObject({ entity: "site", at: NOW, meta: { changed: ["expectations.2", "trackerNotes.log", "noteLines.6"] } });
    expect(JSON.stringify(audit.meta)).not.toContain("Test");
  });

  it("writes nothing when nothing changed", async () => {
    expect(await setStandardTextDefaults(db, MASTER_STANDARD_TEXTS, NOW)).toEqual({ ok: true, changed: false });
    expect(await db.select().from(schema.coachSettings)).toHaveLength(0);
    expect(await audits()).toHaveLength(0);
  });

  it("stores blank boxes as a true clear", async () => {
    expect(await setStandardTextDefaults(db, blank(), NOW)).toEqual({ ok: true, changed: true });
    expect(await getStandardTextDefaults(db)).toEqual(blank());
  });

  it("refuses invalid texts with per-field errors and stores nothing", async () => {
    const bad = structuredClone(MASTER_STANDARD_TEXTS) as unknown as Record<string, unknown>;
    (bad.expectations as string[])[1] = "Test line one\nTest line two";
    (bad.noteLines as string[])[0] = "x".repeat(151);
    bad.disclaimer = 7;
    const result = await setStandardTextDefaults(db, bad, NOW);
    expect(result).toEqual({
      ok: false,
      errors: { "expectations.1": "Keep this on one line", "noteLines.0": "Keep it under 150 characters", disclaimer: "Must be text" },
    });
    expect(await db.select().from(schema.coachSettings)).toHaveLength(0);
    expect(await audits()).toHaveLength(0);
  });

  it("reads a stored row leniently: a missing, wrong-shaped or no longer valid field is blank, the rest kept", async () => {
    await db.insert(schema.coachSettings).values({
      key: "standard_texts",
      value: {
        expectations: ["Test one", 2, "x".repeat(EXPECTATION_MAX + 1)],
        trackerNotes: "not an object",
        overview: "Test overview\nsecond line",
        noteLines: { 3: "Test note four" },
        somethingElse: true,
      },
    });
    const want = blank();
    want.expectations[0] = "Test one";
    want.overview = "Test overview\nsecond line";
    want.noteLines[3] = "Test note four";
    expect(await getStandardTextDefaults(db)).toEqual(want);
  });

  it("audits a stored field that read as blank when a save overwrites it", async () => {
    const stored = structuredClone(MASTER_STANDARD_TEXTS) as unknown as { expectations: unknown[]; noteLines: string[] };
    stored.expectations[1] = 2;
    stored.noteLines[0] = "x".repeat(151);
    await db.insert(schema.coachSettings).values({ key: "standard_texts", value: stored });
    const read = await getStandardTextDefaults(db);
    expect([read.expectations[1], read.noteLines[0]]).toEqual(["", ""]);
    expect(await setStandardTextDefaults(db, read, NOW)).toEqual({ ok: true, changed: true });
    expect((await audits())[0].meta).toEqual({ changed: ["expectations.1", "noteLines.0"] });
    expect((await db.select().from(schema.coachSettings))[0].value).toEqual(read);
  });

  it("reads a stored row that is not an object as all blank", async () => {
    await db.insert(schema.coachSettings).values({ key: "standard_texts", value: ["not", "texts"] });
    expect(await getStandardTextDefaults(db)).toEqual(blank());
  });
});
