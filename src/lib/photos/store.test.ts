import { chmod, mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp, { type Exif } from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { stripJpegMetadata } from "./jpeg-strip";
import { openDiskPhotoStore, type DiskPhotoStore } from "./disk-store";
import { PhotoError, VIEW_SIZE, photoFormat } from "./store";

// Fixtures are generated here: flat-colour fake images with planted fake metadata. No real photos.
const SECRETS = ["GPS-SECRET", "XMP-SECRET", "COMMENT-SECRET", "MPF-SECRET", "TRAILER-SECRET", "IPTC-SECRET", "THUMB-SECRET", "JFXX-SECRET", "ADOBE-SECRET", "RESERVED-SECRET"];

async function fakeJpeg(width = 2400, height = 1800, exif?: Exif, orientation?: number) {
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const k = (y * width + x) * 3;
      raw[k] = (x * 7) & 0xff;
      raw[k + 1] = (y * 5) & 0xff;
      raw[k + 2] = ((x ^ y) * 3) & 0xff;
    }
  let img = sharp(raw, { raw: { width, height, channels: 3 } }).withIccProfile("srgb");
  if (exif) img = img.withExif(exif);
  if (orientation) img = img.withMetadata({ orientation });
  return img.jpeg({ quality: 90 }).toBuffer();
}

const seg = (marker: number, body: string | Uint8Array) => {
  const payload = typeof body === "string" ? Buffer.from(body, "latin1") : Buffer.from(body);
  const len = payload.length + 2;
  return Buffer.concat([Buffer.from([0xff, marker, len >> 8, len & 0xff]), payload]);
};

/** Inserts extra segments right after SOI and a trailer after EOI. */
const plant = (jpeg: Buffer, segments: Buffer[], trailer = "") =>
  Buffer.concat([jpeg.subarray(0, 2), ...segments, jpeg.subarray(2), Buffer.from(trailer, "latin1")]);

/** A JFIF header carrying a 1x1 RGB thumbnail, then hidden bytes. */
const jfifWithThumb = () =>
  seg(0xe0, Buffer.concat([Buffer.from("JFIF\0", "latin1"), Buffer.from([1, 2, 0, 0, 1, 0, 1, 1, 1]), Buffer.from([9, 9, 9]), Buffer.from("THUMB-SECRET", "latin1")]));

const planted = (jpeg: Buffer) =>
  plant(
    jpeg,
    [
      jfifWithThumb(),
      seg(0xe0, Buffer.concat([Buffer.from("JFXX\0\x10", "latin1"), jpeg.subarray(0, 64), Buffer.from("JFXX-SECRET", "latin1")])),
      seg(0xee, "Adobe\0\x64\0\0\0\0\x01ADOBE-SECRET"),
      seg(0xe1, "Exif\0\0GPS-SECRET"),
      seg(0xe1, "http://ns.adobe.com/xap/1.0/\0XMP-SECRET"),
      seg(0xe2, "MPF\0MPF-SECRET"),
      seg(0xed, "Photoshop 3.0\0IPTC-SECRET"),
      seg(0xfe, "COMMENT-SECRET"),
    ],
    "TRAILER-SECRET",
  );

const pixels = async (b: Buffer) => (await sharp(b).raw().toBuffer()).toString("base64");
const hasAny = (b: Buffer) => SECRETS.filter((s) => b.includes(Buffer.from(s, "latin1")));

describe("stripJpegMetadata", () => {
  it("drops every metadata segment and the trailer, keeps ICC, and leaves the pixel data byte for byte", async () => {
    const src = planted(await fakeJpeg(640, 480, { IFD0: { Copyright: "GPS-SECRET" } }));
    expect(hasAny(src)).toHaveLength(SECRETS.length - 1); // all but RESERVED-SECRET (next test)
    const out = stripJpegMetadata(src);
    expect(hasAny(out)).toEqual([]);
    expect(out.includes(Buffer.from("ICC_PROFILE\0", "latin1"))).toBe(true);
    expect(out.subarray(-2)).toEqual(Buffer.from([0xff, 0xd9]));
    expect(await pixels(out)).toBe(await pixels(src));
    const m = await sharp(out).metadata();
    expect([m.exif, m.xmp, m.iptc]).toEqual([undefined, undefined, undefined]);
    expect(m.icc).toBeDefined();
    // The JFIF header is kept, but with no thumbnail; only one SOI (no embedded second image).
    const jfif = out.indexOf(Buffer.from("JFIF\0", "latin1"));
    expect(out.readUInt16BE(jfif - 2)).toBe(16);
    expect([out[jfif + 12], out[jfif + 13]]).toEqual([0, 0]);
    expect(out.indexOf(Buffer.from([0xff, 0xd8]), 2)).toBe(-1);
  });

  it("refuses a segment that is not needed to decode the image, so the store re-encodes instead", async () => {
    const good = await fakeJpeg(64, 64);
    const eoi = good.length - 2;
    for (const marker of [0x02, 0xbf, 0xc8, 0xde, 0xf1, 0xfd]) {
      const src = Buffer.concat([good.subarray(0, eoi), seg(marker, "RESERVED-SECRET"), good.subarray(eoi)]);
      expect(() => stripJpegMetadata(src), `0x${marker.toString(16)}`).toThrow(/not needed/);
    }
    const dnl = Buffer.concat([good.subarray(0, eoi), seg(0xdc, "RESERVED-SECRET"), good.subarray(eoi)]);
    expect(() => stripJpegMetadata(dnl)).toThrow(/DNL/);
  });

  it("steps over fill bytes inside image data", async () => {
    const good = await fakeJpeg(64, 64);
    const eoi = good.length - 2;
    const filled = Buffer.concat([good.subarray(0, eoi), Buffer.from([0xff, 0xff]), good.subarray(eoi)]);
    const out = stripJpegMetadata(filled);
    expect(await pixels(out)).toBe(await pixels(good));
  });

  it("keeps the scan data intact across a progressive JPEG with several scans", async () => {
    const prog = await sharp(await fakeJpeg(320, 240)).jpeg({ progressive: true, quality: 85 }).toBuffer();
    const src = planted(prog);
    const out = stripJpegMetadata(src);
    expect(hasAny(out)).toEqual([]);
    expect(await pixels(out)).toBe(await pixels(src));
  });

  it("refuses things that are not well-formed JPEGs", async () => {
    const good = await fakeJpeg(64, 64);
    expect(() => stripJpegMetadata(Buffer.from("not an image"))).toThrow();
    expect(() => stripJpegMetadata(good.subarray(0, good.length - 40))).toThrow();
    expect(() => stripJpegMetadata(Buffer.from([0xff, 0xd8, 0xff, 0xd9]))).toThrow(/no image data/);
    const badLen = Buffer.from(good);
    badLen[4] = 0xff; // first segment length now runs past the end
    expect(() => stripJpegMetadata(badLen)).toThrow();
  });
});

describe("photo store", () => {
  let base = "";
  let store: DiskPhotoStore;

  beforeAll(async () => {
    base = await mkdtemp(path.join(tmpdir(), "photo-store-test-"));
    store = await openDiskPhotoStore(path.join(base, "photos"));
  });
  afterAll(async () => {
    await rm(base, { recursive: true, force: true });
  });

  const filesOf = (sha256: string, ext: string) => {
    const sub = path.join(store.root, sha256.slice(0, 2));
    return { full: path.join(sub, `${sha256}.${ext}`), view: path.join(sub, `${sha256}.view.jpg`), sub };
  };

  it("stores a JPEG losslessly without metadata, private, with a viewer copy", async () => {
    const src = planted(await fakeJpeg(2400, 1800, { IFD0: { Copyright: "GPS-SECRET" } }));
    const p = await store.put(src);
    expect(p).toMatchObject({ ext: "jpg", method: "lossless", width: 2400, height: 1800, alreadyStored: false });
    expect(p.viewWidth).toBe(VIEW_SIZE);
    expect(p.viewHeight).toBe(1200);
    const f = filesOf(p.sha256, "jpg");
    const full = await readFile(f.full);
    const view = await readFile(f.view);
    expect(hasAny(full)).toEqual([]);
    expect(hasAny(view)).toEqual([]);
    expect((await sharp(view).metadata()).exif).toBeUndefined();
    expect(await pixels(full)).toBe(await pixels(src));
    expect((await stat(f.full)).mode & 0o777).toBe(0o600);
    expect((await stat(f.view)).mode & 0o777).toBe(0o600);
    expect((await stat(f.sub)).mode & 0o777).toBe(0o700);
    expect((await stat(store.root)).mode & 0o777).toBe(0o700);
    expect(await store.verify(p)).toEqual({ ok: true });
    expect(await store.read(p, "view")).toEqual(view);
  });

  it("freshens a kept file's modified time, and removes only files older than asked", async () => {
    const src = await fakeJpeg(320, 240);
    const p = await store.put(src);
    const f = filesOf(p.sha256, "jpg");
    const old = new Date(Date.now() - 3 * 3_600_000);
    for (const file of [f.full, f.view]) await utimes(file, old, old);
    expect((await store.put(src)).alreadyStored).toBe(true);
    for (const file of [f.full, f.view]) expect(Date.now() - (await stat(file)).mtimeMs).toBeLessThan(60_000);

    expect(await store.remove(p, { minAgeMs: 3_600_000 })).toBe(false);
    expect(await store.verify(p)).toEqual({ ok: true });
    expect(await store.remove(p, { minAgeMs: 3_600_000, now: new Date(Date.now() + 2 * 3_600_000) })).toBe(true);
    expect(await store.verify(p)).toEqual({ ok: false, problem: "full photo is missing" });
    expect(await store.remove(p)).toBe(true);
  });

  it("is a no-op for the same photo again, and repairs a missing or damaged file", async () => {
    const src = await fakeJpeg(800, 600);
    const first = await store.put(src);
    const again = await store.put(src);
    expect(again).toEqual({ ...first, alreadyStored: true });

    const f = filesOf(first.sha256, "jpg");
    await rm(f.view);
    expect(await store.verify(first)).toEqual({ ok: false, problem: "viewer copy is missing" });
    const repaired = await store.put(src);
    expect(repaired.alreadyStored).toBe(false);
    expect(await store.verify(repaired)).toEqual({ ok: true });

    await writeFile(f.full, Buffer.from("garbage"));
    expect(await store.verify(first)).toEqual({ ok: false, problem: "full photo does not match its recorded hash" });
    const fixed = await store.put(src);
    expect(fixed.fileSha256).toBe(first.fileSha256);
    expect(await store.verify(first)).toEqual({ ok: true });
  });

  it("rewrites a stored file that was damaged but still decodes", async () => {
    const src = await fakeJpeg(800, 600);
    const p = await store.put(src);
    const f = filesOf(p.sha256, "jpg");
    const bytes = await readFile(f.full);
    bytes[bytes.length - 200] ^= 0x5a; // flip bits inside the scan data
    bytes[bytes.length - 300] ^= 0x33;
    await writeFile(f.full, bytes);
    await sharp(bytes).raw().toBuffer(); // still decodes (libjpeg only warns)
    expect((await store.verify(p)).ok).toBe(false);
    const again = await store.put(src);
    expect(again).toEqual({ ...p, alreadyStored: false });
    expect(await store.verify(p)).toEqual({ ok: true });
  });

  it("gives one result for concurrent puts of the same photo and leaves no temp files", async () => {
    const src = await fakeJpeg(900, 700, undefined, 6);
    const results = await Promise.all([1, 2, 3, 4].map(() => store.put(src)));
    const ids = new Set(results.map((r) => `${r.fileSha256}/${r.viewSha256}`));
    expect(ids.size).toBe(1);
    expect(await store.verify(results[0])).toEqual({ ok: true });
    const { readdir } = await import("node:fs/promises");
    expect((await readdir(filesOf(results[0].sha256, "jpg").sub)).filter((n) => n.endsWith(".tmp"))).toEqual([]);
  });

  it("applies an EXIF rotation and re-encodes, since a lossless strip would lose it", async () => {
    const src = await fakeJpeg(600, 400, { IFD0: { Copyright: "GPS-SECRET" } }, 6);
    expect((await sharp(src).metadata()).orientation).toBe(6);
    const p = await store.put(src);
    expect(p).toMatchObject({ method: "reencoded", ext: "jpg", width: 400, height: 600 });
    const m = await sharp(await store.read(p, "full")).metadata();
    expect(m.orientation ?? 1).toBe(1);
    expect(m.exif).toBeUndefined();
  });

  it("re-encodes PNG as PNG and WebP as JPEG, both without metadata", async () => {
    const png = await sharp(await fakeJpeg(300, 200)).withExif({ IFD0: { Copyright: "GPS-SECRET" } }).png().toBuffer();
    expect((await sharp(png).metadata()).exif).toBeDefined();
    const p1 = await store.put(png);
    expect(p1).toMatchObject({ ext: "png", method: "reencoded" });
    expect((await sharp(await store.read(p1, "full")).metadata()).exif).toBeUndefined();

    const webp = await sharp(await fakeJpeg(300, 200)).withExif({ IFD0: { Copyright: "GPS-SECRET" } }).webp().toBuffer();
    const p2 = await store.put(webp);
    expect(p2).toMatchObject({ ext: "jpg", method: "reencoded" });
    expect(hasAny(await store.read(p2, "full"))).toEqual([]);
  });

  it("refuses empty, unreadable, unsupported and truncated files with a PhotoError", async () => {
    await expect(store.put(new Uint8Array())).rejects.toBeInstanceOf(PhotoError);
    await expect(store.put(Buffer.from("hello, not a photo"))).rejects.toThrow(/not a readable image/);
    const gif = await sharp(await fakeJpeg(32, 32)).gif().toBuffer();
    await expect(store.put(gif)).rejects.toThrow(/unsupported image type: gif/);
    const good = await fakeJpeg(800, 600);
    await expect(store.put(good.subarray(0, Math.floor(good.length * 0.6)))).rejects.toBeInstanceOf(PhotoError);
  });

  it("refuses anything but JPEG, PNG and WebP by its first bytes, before sharp reads it", async () => {
    const jpeg = await fakeJpeg(32, 32);
    const tiff = await sharp(jpeg).tiff().toBuffer();
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8"/></svg>');
    const heif = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypheic", "latin1"), Buffer.alloc(16)]);
    expect([jpeg, await sharp(jpeg).png().toBuffer(), await sharp(jpeg).webp().toBuffer()].map(photoFormat)).toEqual(["jpeg", "png", "webp"]);
    expect([tiff, svg, heif, await sharp(jpeg).gif().toBuffer(), Buffer.from("RIFF0000WAVE")].map(photoFormat)).toEqual([null, null, null, null, null]);
    await expect(store.put(tiff)).rejects.toThrow(/unsupported image type: tiff/);
    await expect(store.put(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), svg]))).rejects.toThrow(/unsupported image type: svg/);
    await expect(store.put(svg)).rejects.toThrow(/unsupported image type: svg/);
    await expect(store.put(heif)).rejects.toThrow(/unsupported image type: heif/);
    await expect(store.put(Buffer.from([0x00, 0x01, 0x02, 0x03]))).rejects.toThrow(/not a readable image/);
    // The right first bytes and nothing behind them: sharp runs and fails.
    await expect(store.put(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]))).rejects.toThrow(/not a readable image/);
  });

  it("refuses a bad photo id instead of building a path from it", async () => {
    const bad = { sha256: "../../etc/passwd", ext: "jpg" as const, fileSha256: "", viewSha256: "" };
    expect(await store.verify(bad)).toEqual({ ok: false, problem: "bad photo id" });
    await expect(store.read(bad, "full")).rejects.toThrow(/bad photo id/);
  });

  it("refuses a relative folder, a folder inside the repo, and a folder others can read", async () => {
    await expect(openDiskPhotoStore("photos")).rejects.toThrow(/absolute/);
    const repo = path.join(base, "repo");
    await mkdir(repo);
    await expect(openDiskPhotoStore(path.join(repo, "data", "photos"), { repoDir: repo })).rejects.toThrow(/inside the repo/);
    await expect(stat(path.join(repo, "data"))).rejects.toThrow(); // refused before creating anything
    await expect(openDiskPhotoStore(path.join(repo, "..photos"), { repoDir: repo })).rejects.toThrow(/inside the repo/);
    // Without an override the repo is found from the module's own location, not the working directory.
    const here = path.resolve(__dirname, "..", "..", "..", "tmp-photo-store-test");
    await expect(openDiskPhotoStore(here)).rejects.toThrow(/inside the repo/);
    await expect(stat(here)).rejects.toThrow();
    const open = path.join(base, "open");
    await mkdir(open);
    await chmod(open, 0o755);
    await expect(openDiskPhotoStore(open)).rejects.toThrow(/chmod 700/);
  });
});
