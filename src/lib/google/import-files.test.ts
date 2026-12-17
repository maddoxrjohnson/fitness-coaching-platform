import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import * as schema from "../../db/schema";
import { applyMigrations } from "../../db/migrate-sql";
import { testPg } from "../../db/test-pg";
import type { Db } from "../../db/types";
import { diskGoogleFiles } from "../sheets/google-api";
import { importGoogleFiles } from "./import-files";
import { getGoogleFiles } from "./store";

// Made-up ids and addresses only.
const NOW = new Date("2026-11-23T12:00:00Z");
let db: Db;

beforeAll(async () => {
  const pg = testPg();
  await applyMigrations((s) => pg.exec(s));
  db = drizzle(pg, { schema }) as unknown as Db;
});

const audits = async () => (await db.select().from(schema.auditLog)).filter((r) => r.action === "settings.google_files");

describe("importGoogleFiles", () => {
  it("dry-runs, applies, is idempotent and audits field names only", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gcfg-"));
    writeFileSync(join(dir, "template-id"), "fakeTemplate0001\n");
    writeFileSync(join(dir, "prepared-template-id"), "fakePrepared0001\n");
    writeFileSync(join(dir, "test-sheet-id"), "  \n");
    writeFileSync(join(dir, "checkin-inbox-folder-id"), "fakeInbox0001");
    writeFileSync(join(dir, "checkin-done-folder-id"), "fakeDone0001");
    writeFileSync(join(dir, "sa.json"), JSON.stringify({ client_email: "bot@example.com", private_key: "fake" }));
    const disk = diskGoogleFiles(dir);

    const dry = await importGoogleFiles(db, disk, { apply: false, now: NOW });
    expect(dry).toEqual({
      written: false,
      fields: { templateId: "new", preparedTemplateId: "new", testSheetId: "missing", inboxFolderId: "new", doneFolderId: "new", serviceAccountEmail: "new" },
    });
    expect(await getGoogleFiles(db)).toEqual({});
    expect(await audits()).toEqual([]);

    const applied = await importGoogleFiles(db, disk, { apply: true, now: NOW });
    expect(applied.written).toBe(true);
    expect(await getGoogleFiles(db)).toEqual({
      templateId: "fakeTemplate0001",
      preparedTemplateId: "fakePrepared0001",
      inboxFolderId: "fakeInbox0001",
      doneFolderId: "fakeDone0001",
      serviceAccountEmail: "bot@example.com",
    });
    const [audit] = await audits();
    expect(audit.meta).toEqual({ changed: ["templateId", "preparedTemplateId", "inboxFolderId", "doneFolderId", "serviceAccountEmail"] });
    expect(JSON.stringify(audit)).not.toMatch(/fake|bot@example\.com/);

    const again = await importGoogleFiles(db, disk, { apply: true, now: NOW });
    expect(again.written).toBe(false);
    expect(Object.values(again.fields).every((s) => s === "same" || s === "missing")).toBe(true);
    expect(await audits()).toHaveLength(1);

    // A changed id is reported, written only with --apply, and a file gone from disk keeps the stored id.
    writeFileSync(join(dir, "template-id"), "fakeTemplate0002\n");
    writeFileSync(join(dir, "prepared-template-id"), "");
    const changed = diskGoogleFiles(dir);
    expect((await importGoogleFiles(db, changed, { apply: false, now: NOW })).fields).toMatchObject({ templateId: "would change", preparedTemplateId: "missing" });
    expect((await getGoogleFiles(db)).templateId).toBe("fakeTemplate0001");
    await importGoogleFiles(db, changed, { apply: true, now: NOW });
    expect(await getGoogleFiles(db)).toMatchObject({ templateId: "fakeTemplate0002", preparedTemplateId: "fakePrepared0001" });
    expect((await audits()).map((a) => a.meta)).toEqual([audit.meta, { changed: ["templateId"] }]);
  });
});
