import { createHash } from "node:crypto";
import { mkdtemp, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { drizzle } from "drizzle-orm/pglite";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applyMigrations } from "../../db/migrate-sql";
import * as schema from "../../db/schema";
import { testPg } from "../../db/test-pg";
import type { Access } from "../auth/access";
import { type ServePhotoDeps, servePhoto } from "./serve";
import { blobPaths, blobPhotoStore } from "./blob-store";
import { memoryBlobClient } from "./blob-test-helpers";
import { openDiskPhotoStore, type DiskPhotoStore } from "./disk-store";
import { PhotoError, type StoredPhoto } from "./store";

describe("servePhoto", () => {
  const pg = testPg();
  const db = drizzle(pg, { schema });
  let base = "";
  let store: DiskPhotoStore;
  let jpg: StoredPhoto;
  let png: StoredPhoto;
  let unreferenced: StoredPhoto;
  const deps = (access: Access = "signed-in"): ServePhotoDeps => ({ access: async () => access, db: async () => db, store: async () => store });

  const row = (p: StoredPhoto) => ({
    sha256: p.sha256,
    ext: p.ext,
    width: p.width,
    height: p.height,
    fileSha256: p.fileSha256,
    fileBytes: p.fileBytes,
    viewSha256: p.viewSha256,
    viewWidth: p.viewWidth,
    viewHeight: p.viewHeight,
    method: p.method,
  });

  beforeAll(async () => {
    await applyMigrations((s) => pg.exec(s));
    base = await mkdtemp(path.join(tmpdir(), "photo-serve-test-"));
    store = await openDiskPhotoStore(path.join(base, "photos"));
    const image = sharp({ create: { width: 40, height: 30, channels: 3, background: { r: 10, g: 90, b: 200 } } });
    jpg = await store.put(await image.clone().jpeg().toBuffer());
    png = await store.put(await image.clone().png().toBuffer());
    unreferenced = await store.put(await image.clone().flip().tint("#808080").jpeg({ quality: 50 }).toBuffer());
    await db.insert(schema.photos).values([row(jpg), row(png), row(unreferenced)]);
    const [c] = await db.insert(schema.clients).values({ displayName: "Riley Example", timezone: "UTC" }).returning();
    const at = new Date("2026-10-05T12:00:00Z");
    const message = { clientId: c.id, kind: "photo", sentAt: at, wallTime: "x", text: "", textAsOf: at };
    await db.insert(schema.checkinMessages).values([
      { ...message, fingerprint: "a", photoSha256: jpg.sha256 },
      { ...message, fingerprint: "b", photoSha256: png.sha256 },
    ]);
  });

  afterAll(async () => {
    await pg.close();
    await rm(base, { recursive: true, force: true });
  });

  it("serves the viewer copy by default as JPEG, with no caching", async () => {
    const res = await servePhoto(png.sha256, null, deps());
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const bytes = Buffer.from(await res.arrayBuffer());
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(png.viewSha256);
  });

  it("serves the full file with the type of its extension", async () => {
    const asPng = await servePhoto(png.sha256, "full", deps("open"));
    expect(asPng.headers.get("content-type")).toBe("image/png");
    expect(asPng.headers.get("cache-control")).toBe("private, no-store");
    expect(asPng.headers.get("x-content-type-options")).toBe("nosniff");
    expect(createHash("sha256").update(Buffer.from(await asPng.arrayBuffer())).digest("hex")).toBe(png.fileSha256);
    const asJpg = await servePhoto(jpg.sha256, "full", deps());
    expect(asJpg.headers.get("content-type")).toBe("image/jpeg");
  });

  it("answers 401 without a session and touches nothing", async () => {
    const dbSpy = vi.fn(async () => db);
    const res = await servePhoto(jpg.sha256, null, { ...deps("needs-sign-in"), db: dbSpy });
    expect(res.status).toBe(401);
    expect(await res.text()).toBe("");
    expect(dbSpy).not.toHaveBeenCalled();
  });

  it("answers 404 when the app is not available", async () => {
    expect((await servePhoto(jpg.sha256, null, deps("not-configured"))).status).toBe(404);
    expect((await servePhoto(jpg.sha256, null, deps("not-found"))).status).toBe(404);
  });

  it("refuses a bad hash before anything else", async () => {
    const access = vi.fn(async (): Promise<Access> => "signed-in");
    for (const bad of ["", "abc", jpg.sha256.toUpperCase(), `${jpg.sha256}0`, `../${jpg.sha256.slice(3)}`, `${jpg.sha256.slice(0, 63)}g`]) {
      expect((await servePhoto(bad, null, { ...deps(), access })).status).toBe(404);
    }
    expect(access).not.toHaveBeenCalled();
  });

  it("refuses an unknown size", async () => {
    expect((await servePhoto(jpg.sha256, "original", deps())).status).toBe(404);
  });

  it("refuses a stored photo no check-in message refers to, and an unknown hash", async () => {
    expect((await servePhoto(unreferenced.sha256, null, deps())).status).toBe(404);
    expect((await servePhoto("0".repeat(64), null, deps())).status).toBe(404);
  });

  it("streams from the Blob store the same way, and a missing object answers like a missing file", async () => {
    const { client, objects } = memoryBlobClient();
    const blob = blobPhotoStore(client);
    for (const size of ["full", "view"] as const) {
      const key = blobPaths(png.sha256, "png")[size];
      await client.put(key, await store.read(png, size), "image/png");
    }
    const blobDeps = { ...deps(), store: async () => blob };
    const res = await servePhoto(png.sha256, "full", blobDeps);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(createHash("sha256").update(Buffer.from(await res.arrayBuffer())).digest("hex")).toBe(png.fileSha256);

    objects.delete(blobPaths(png.sha256, "png").view);
    const logged = vi.spyOn(console, "error");
    const gone = await servePhoto(png.sha256, "view", blobDeps);
    expect([gone.status, await gone.text()]).toEqual([404, ""]);
    expect(logged.mock.calls).toEqual([["Photo route could not read a photo: ENOENT"]]);
    logged.mockRestore();
  });

  it("logs only an error's class name, never its message", async () => {
    const logged = vi.spyOn(console, "error");
    const failing = { ...deps(), store: async () => ({ readStream: async () => Promise.reject(new PhotoError(`bad ${jpg.sha256}`)) }) };
    expect((await servePhoto(jpg.sha256, "view", failing)).status).toBe(404);
    expect(logged.mock.calls).toEqual([["Photo route could not read a photo: PhotoError"]]);
    logged.mockRestore();
  });

  it("answers 404 with no detail, and logs only the kind of error, when the file is gone", async () => {
    await unlink(path.join(store.root, jpg.sha256.slice(0, 2), `${jpg.sha256}.view.jpg`));
    const logged = vi.spyOn(console, "error");
    const res = await servePhoto(jpg.sha256, "view", deps());
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("");
    expect(logged.mock.calls).toEqual([["Photo route could not read a photo: ENOENT"]]);
    logged.mockRestore();
  });

  it("answers 404 when the database fails, without letting the error through", async () => {
    const res = await servePhoto(jpg.sha256, null, { ...deps(), db: async () => Promise.reject(new Error(`failed for ${jpg.sha256}`)) });
    expect(res.status).toBe(404);
  });
});
