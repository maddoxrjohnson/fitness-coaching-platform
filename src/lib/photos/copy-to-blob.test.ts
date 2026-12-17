import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { drizzle } from "drizzle-orm/pglite";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../../db/migrate-sql";
import * as schema from "../../db/schema";
import { testPg } from "../../db/test-pg";
import type { Db } from "../../db/types";
import { blobPaths, blobPhotoStore } from "./blob-store";
import { memoryBlobClient } from "./blob-test-helpers";
import { copyComplete, copyPhotosToBlob } from "./copy-to-blob";
import { openDiskPhotoStore, type DiskPhotoStore } from "./disk-store";
import type { StoredPhoto } from "./store";

// Generated fake images only.
const fakeJpeg = (seed: number) =>
  sharp({ create: { width: 64 + seed, height: 48, channels: 3, background: { r: seed * 20, g: 90, b: 160 } } })
    .jpeg()
    .toBuffer();

describe("copyPhotosToBlob", () => {
  const pg = testPg();
  const db = drizzle(pg, { schema }) as unknown as Db;
  let base = "";
  let disk: DiskPhotoStore;
  let n = 0;

  beforeAll(async () => {
    await applyMigrations((s) => pg.exec(s));
    base = await mkdtemp(path.join(tmpdir(), "copy-to-blob-test-"));
  });
  afterAll(async () => {
    await pg.close();
    await rm(base, { recursive: true, force: true });
  });
  beforeEach(async () => {
    await db.delete(schema.photos);
    disk = await openDiskPhotoStore(path.join(base, `photos-${++n}`));
  });

  const stored = async (seed: number) => {
    const p = await disk.put(await fakeJpeg(seed));
    await db.insert(schema.photos).values(p); // drizzle leaves out alreadyStored, which is not a column
    return p;
  };
  const filePath = (p: StoredPhoto, size: "full" | "view") =>
    path.join(disk.root, p.sha256.slice(0, 2), size === "full" ? `${p.sha256}.${p.ext}` : `${p.sha256}.view.jpg`);

  it("counts in a dry run without writing, uploads and verifies with apply, and uploads nothing the second time", async () => {
    const photos = [await stored(1), await stored(2)];
    const { client, objects } = memoryBlobClient();

    const dry = await copyPhotosToBlob(db, disk, client, { apply: false });
    expect(dry).toEqual({ rows: 2, alreadyInBlob: 0, onDisk: 4, missingOnDisk: 0, wrongOnDisk: 0, toUpload: 4, uploaded: 0, failed: 0 });
    expect(copyComplete(dry, false)).toBe(false);
    expect(objects.size).toBe(0);

    const applied = await copyPhotosToBlob(db, disk, client, { apply: true });
    expect(applied).toEqual({ ...dry, uploaded: 4 });
    expect(copyComplete(applied, true)).toBe(true);
    const blob = blobPhotoStore(client);
    for (const p of photos) {
      expect(await blob.verify(p)).toEqual({ ok: true });
      expect((await blob.read(p, "full")).equals(await disk.read(p, "full"))).toBe(true);
    }
    expect([...objects.keys()].sort()).toEqual(photos.flatMap((p) => Object.values(blobPaths(p.sha256, p.ext))).sort());

    const again = await copyPhotosToBlob(db, disk, client, { apply: true });
    expect(again).toEqual({ rows: 2, alreadyInBlob: 4, onDisk: 0, missingOnDisk: 0, wrongOnDisk: 0, toUpload: 0, uploaded: 0, failed: 0 });
    expect(copyComplete(again, true)).toBe(true);
    expect(copyComplete(await copyPhotosToBlob(db, disk, client, { apply: false }), false)).toBe(true);

    // Once Blob holds them, the disk no longer matters: gone or changed there, the copy is still complete.
    await rm(filePath(photos[0], "full"));
    await writeFile(filePath(photos[1], "view"), Buffer.from("garbage"));
    const later = await copyPhotosToBlob(db, disk, client, { apply: false });
    expect(later).toEqual({ rows: 2, alreadyInBlob: 4, onDisk: 0, missingOnDisk: 0, wrongOnDisk: 0, toUpload: 0, uploaded: 0, failed: 0 });
    expect(copyComplete(later, false)).toBe(true);
  });

  it("reports files missing or damaged on disk, replaces a wrong copy in Blob, and counts an upload that does not verify", async () => {
    const [gone, damaged, wrongInBlob, ok] = [await stored(3), await stored(4), await stored(5), await stored(6)];
    await rm(filePath(gone, "full"));
    await rm(filePath(gone, "view"));
    await writeFile(filePath(damaged, "view"), Buffer.from("garbage"));
    const { client, objects } = memoryBlobClient();
    await client.put(blobPaths(wrongInBlob.sha256, "jpg").full, Buffer.from("old bytes"), "image/jpeg");

    const r = await copyPhotosToBlob(db, disk, client, { apply: true });
    expect(r).toEqual({ rows: 4, alreadyInBlob: 0, onDisk: 5, missingOnDisk: 2, wrongOnDisk: 1, toUpload: 5, uploaded: 5, failed: 0 });
    expect(copyComplete(r, true)).toBe(false);
    expect(await blobPhotoStore(client).verify(wrongInBlob)).toEqual({ ok: true });
    expect(objects.has(blobPaths(damaged.sha256, "jpg").view)).toBe(false);

    // A store that loses what it is sent: every upload fails its check.
    const lossy = memoryBlobClient();
    const broken = { ...lossy.client, put: (p: string, _b: Buffer, t: string) => lossy.client.put(p, Buffer.from("lost"), t) };
    await db.delete(schema.photos);
    await db.insert(schema.photos).values(ok);
    const failed = await copyPhotosToBlob(db, disk, broken, { apply: true });
    expect(failed).toMatchObject({ toUpload: 2, uploaded: 0, failed: 2 });
    expect(copyComplete(failed, true)).toBe(false);
  });
});
