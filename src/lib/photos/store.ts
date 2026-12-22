import { createHash } from "node:crypto";
import sharp, { type Metadata, type OutputInfo } from "sharp";
import { stripJpegMetadata } from "./jpeg-strip";

/**
 * Private photo store: on the local disk (./disk-store.ts) or in a private Vercel Blob store on the server
 * (./blob-store.ts); `openPhotoStore` (./open-store.ts) picks one. Each photo is keyed by the SHA-256 of the bytes as
 * they arrived (as in the export zip), so a re-import of the same photo is a no-op. Two files are kept per photo, both
 * without metadata (no EXIF/GPS, XMP, IPTC, comments), at the same place in either store:
 *   <aa>/<sha256>.<jpg|png>   the full photo (JPEGs losslessly stripped when possible)
 *   <aa>/<sha256>.view.jpg    a smaller copy for the dashboard viewer
 *
 * This module never touches the database. The importer stores the hashes `put` returns (they can
 * change after a sharp upgrade, when a re-import rewrites the files) and calls `verify` on every
 * photo of an export before it moves that export's zip to Done. A `PhotoError` from `put` concerns
 * that one photo (unsupported, damaged, truncated): flag it for review, do not abort the import.
 * "Delete this person" (src/lib/people/delete.ts) calls `remove` once no message refers to a photo any more.
 */

export const MAX_INPUT_BYTES = 50 * 1024 * 1024;
/** Long side of the viewer copy, in pixels. */
export const VIEW_SIZE = 1600;
const VIEW_QUALITY = 80;
const REENCODE_QUALITY = 95;
const SHA256 = /^[0-9a-f]{64}$/;
/** Refuse images over 100 megapixels (decompression bombs); phone photos are well under 50. */
export const PHOTO_INPUT = { failOn: "error", limitInputPixels: 100_000_000 } as const;
const IN = PHOTO_INPUT;
/** The formats the store keeps; anything else is refused. */
export const storableFormat = (format: string | undefined) => format === "jpeg" || format === "png" || format === "webp";

const startsWith = (b: Uint8Array, at: number, sig: readonly number[]) => b.length >= at + sig.length && sig.every((x, i) => b[at + i] === x);
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));

/**
 * The storable format the file's first bytes announce (JPEG, PNG or WebP, as `storableFormat`), or null. Checked
 * before sharp sees untrusted bytes, so its parsers for every other format (GIF, TIFF, SVG, HEIF and more) never run
 * on them.
 */
export function photoFormat(b: Uint8Array): "jpeg" | "png" | "webp" | null {
  if (startsWith(b, 0, [0xff, 0xd8, 0xff])) return "jpeg";
  if (startsWith(b, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (startsWith(b, 0, ascii("RIFF")) && startsWith(b, 8, ascii("WEBP"))) return "webp";
  return null;
}

/** A name for a refused file's type, for the error only; never used to read it. */
function refusedType(b: Uint8Array): string | null {
  if (startsWith(b, 0, ascii("GIF8"))) return "gif";
  if (startsWith(b, 0, [0x49, 0x49, 0x2a, 0x00]) || startsWith(b, 0, [0x4d, 0x4d, 0x00, 0x2a])) return "tiff";
  if (startsWith(b, 4, ascii("ftyp"))) return "heif";
  if (startsWith(b, 0, ascii("<")) || startsWith(b, 0, [0xef, 0xbb, 0xbf, 0x3c])) return "svg";
  return null;
}

export type PhotoExt = "jpg" | "png";

export type StoredPhoto = {
  /** SHA-256 of the bytes as received. The photo's identity and de-duplication key. */
  sha256: string;
  ext: PhotoExt;
  /** Pixel size of the stored full photo (after applying any EXIF rotation). */
  width: number;
  height: number;
  /** SHA-256 and size of the stored full file, for later verification. */
  fileSha256: string;
  fileBytes: number;
  viewSha256: string;
  viewWidth: number;
  viewHeight: number;
  /** "lossless": JPEG with metadata segments removed. "reencoded": decoded and written again. */
  method: "lossless" | "reencoded";
  /** True when both files were already in the store, byte for byte as they would be written now. */
  alreadyStored: boolean;
};

export type PhotoRef = Pick<StoredPhoto, "sha256" | "ext" | "fileSha256" | "viewSha256">;

export type VerifyResult = { ok: true } | { ok: false; problem: string };

export class PhotoError extends Error {
  override name = "PhotoError";
}

export const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

type Prepared = { bytes: Buffer; ext: PhotoExt; width: number; height: number; method: StoredPhoto["method"] };

/** Metadata blocks sharp reports; a stored file must have none of them. */
async function metadataProblem(bytes: Buffer): Promise<string | null> {
  const m = await sharp(bytes, IN).metadata();
  if (m.exif || m.xmp || m.iptc || (m.comments && m.comments.length > 0)) return "still has metadata";
  if (m.orientation && m.orientation !== 1) return "still has a rotation tag";
  return null;
}

/** Decodes every pixel (catches truncated or corrupt data) and returns the size. */
async function decodedSize(bytes: Buffer): Promise<{ width: number; height: number }> {
  const { info } = await sharp(bytes, IN).raw().toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height };
}

async function prepareFull(input: Buffer): Promise<Prepared> {
  const format = photoFormat(input);
  if (format === null) {
    const type = refusedType(input);
    throw new PhotoError(type ? `unsupported image type: ${type}` : "not a readable image");
  }
  let meta: Metadata;
  try {
    meta = await sharp(input, IN).metadata();
  } catch {
    throw new PhotoError("not a readable image");
  }
  // sharp reads the file as what its bytes say, so this holds; if it ever did not, refuse rather than guess.
  if (!storableFormat(meta.format) || meta.format !== format) {
    throw new PhotoError(`unsupported image type: ${meta.format ?? "unknown"}`);
  }
  const rotated = !!meta.orientation && meta.orientation !== 1;

  if (meta.format === "jpeg" && !rotated) {
    try {
      const bytes = stripJpegMetadata(input);
      if (!(await metadataProblem(bytes))) {
        const size = await decodedSize(bytes);
        if (size.width === meta.width && size.height === meta.height) return { bytes, ext: "jpg", ...size, method: "lossless" };
      }
    } catch {
      // Malformed for the segment walk, or sharp could not decode the result: re-encode instead.
    }
  }

  let out: { data: Buffer; info: OutputInfo };
  try {
    const base = sharp(input, IN).autoOrient();
    out =
      meta.format === "png"
        ? await base.png().toBuffer({ resolveWithObject: true })
        : await base.jpeg({ quality: REENCODE_QUALITY, chromaSubsampling: "4:4:4" }).toBuffer({ resolveWithObject: true });
  } catch {
    throw new PhotoError("the image data is damaged and cannot be decoded");
  }
  if (await metadataProblem(out.data)) throw new PhotoError("could not remove the photo's metadata");
  return {
    bytes: out.data,
    ext: meta.format === "png" ? "png" : "jpg",
    width: out.info.width,
    height: out.info.height,
    method: "reencoded",
  };
}

async function makeView(full: Buffer) {
  const out = await sharp(full, IN)
    .resize({ width: VIEW_SIZE, height: VIEW_SIZE, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: VIEW_QUALITY })
    .toBuffer({ resolveWithObject: true });
  return { bytes: out.data, width: out.info.width, height: out.info.height };
}

/** A stored photo ready to write: the full file and viewer copy, and what `put` returns apart from `alreadyStored`. */
type PreparedPhoto = { full: Buffer; view: Buffer; photo: Omit<StoredPhoto, "alreadyStored"> };

/** The part of `put` both stores share: checks the input, strips the metadata and makes the viewer copy. */
export async function preparePhoto(input: Uint8Array): Promise<PreparedPhoto> {
  if (input.length === 0) throw new PhotoError("empty file");
  if (input.length > MAX_INPUT_BYTES) throw new PhotoError("photo is larger than 50 MB");
  const source = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  const sha256 = sha(source);
  const prepared = await prepareFull(source);
  const view = await makeView(prepared.bytes);
  return {
    full: prepared.bytes,
    view: view.bytes,
    photo: {
      sha256,
      ext: prepared.ext,
      width: prepared.width,
      height: prepared.height,
      fileSha256: sha(prepared.bytes),
      fileBytes: prepared.bytes.length,
      viewSha256: sha(view.bytes),
      viewWidth: view.width,
      viewHeight: view.height,
      method: prepared.method,
    },
  };
}

/** The photo's folder and two file names in either store. Refuses anything but a hash and a known type. */
export function photoFileNames(sha256: string, ext: PhotoExt) {
  if (!SHA256.test(sha256)) throw new PhotoError("bad photo id");
  if (ext !== "jpg" && ext !== "png") throw new PhotoError("bad photo type");
  return { sub: sha256.slice(0, 2), full: `${sha256}.${ext}`, view: `${sha256}.view.jpg` };
}

/**
 * The part of `verify` both stores share. `read` gives the current bytes of one of the photo's two files, or null when it
 * is missing; it is only called for an id `photoFileNames` accepts.
 */
export async function verifyPhoto(ref: PhotoRef, read: (size: "full" | "view") => Promise<Buffer | null>): Promise<VerifyResult> {
  try {
    photoFileNames(ref.sha256, ref.ext);
  } catch (e) {
    return { ok: false, problem: (e as Error).message };
  }
  for (const [size, want, label] of [
    ["full", ref.fileSha256, "full photo"],
    ["view", ref.viewSha256, "viewer copy"],
  ] as const) {
    const bytes = await read(size);
    if (!bytes) return { ok: false, problem: `${label} is missing` };
    if (sha(bytes) !== want) return { ok: false, problem: `${label} does not match its recorded hash` };
  }
  return { ok: true };
}

const FILE_NAME = /^([0-9a-f]{64})\.(jpg|png|view\.jpg)$/;

/** Reads a stored file's name back (`sub` is its folder, which must be the hash's first two characters); null for anything else. */
export function parsePhotoFileName(sub: string, name: string): Omit<StoredFile, "changedAt"> | null {
  const m = FILE_NAME.exec(name);
  if (!m || sub !== m[1].slice(0, 2)) return null;
  return m[2] === "view.jpg" ? { sha256: m[1], kind: "view", ext: "jpg" } : { sha256: m[1], kind: "full", ext: m[2] as PhotoExt };
}

/** One file in the store. `ext` is the file's own (always "jpg" for a viewer copy). */
export type StoredFile = { sha256: string; kind: "full" | "view"; ext: PhotoExt; changedAt: Date };

export type PhotoStore = {
  put(input: Uint8Array): Promise<StoredPhoto>;
  verify(ref: PhotoRef): Promise<VerifyResult>;
  read(ref: Pick<PhotoRef, "sha256" | "ext">, size: "full" | "view"): Promise<Buffer>;
  /**
   * The same bytes as a stream, for the photo route (a Vercel function's buffered response is capped at 4.5 MB, and a
   * full photo can be larger). A missing file throws as `read` does, with code ENOENT, before any byte is sent.
   */
  readStream(ref: Pick<PhotoRef, "sha256" | "ext">, size: "full" | "view"): Promise<ReadableStream<Uint8Array>>;
  /**
   * Removes the photo's two files; one already missing counts as removed. With `minAgeMs`, returns false and leaves the
   * photo when either file was changed more recently than that, including one changed while the removal ran (the other
   * file may then already be gone, which is harmless: a `put` writes both). Any other failure is thrown.
   */
  remove(ref: Pick<PhotoRef, "sha256" | "ext">, opts?: { minAgeMs?: number; now?: Date }): Promise<boolean>;
  /** Every photo file in the store, with when it was last written (or kept by a `put`), for the leftover-file sweep. */
  list(): AsyncIterable<StoredFile>;
};
