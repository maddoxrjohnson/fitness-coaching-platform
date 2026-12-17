/**
 * WhatsApp HD photos reach a chat export as two attachments: a small copy (long side 1024) and, about a second later,
 * the full photo. The chat shows one photo, and the two files differ in every byte, so hashes cannot match them. Here a
 * small copy is matched to its full photo by time, shape and how the two look at very low resolution, so the importer
 * can leave the small one out. Mechanical only, and it errs towards keeping: a photo that cannot be read or whose
 * match is in any doubt stays, because a doubled photo is visible and a lost one is not.
 */
import sharp from "sharp";
import { PHOTO_INPUT, photoFormat, storableFormat } from "../photos/store";
import type { ExportMessage } from "./export-parse";

/**
 * On the first real export the full photo came 0 to 2 seconds after its small copy. Exports without seconds read every
 * photo in a minute as gap 0, so there the window is up to a minute wide; the shape and picture checks still apply.
 */
const WINDOW_MS = 5_000;
/** Every small copy on the first real export had a long side of exactly 1024; a larger photo is a photo in its own right. */
const MAX_SMALL_LONG_SIDE = 1024;
const MIN_SIZE_RATIO = 2;
const MAX_ASPECT_DIFFERENCE = 0.01;
const THUMB_SIDE = 32;
/**
 * Largest mean grey-level difference (0-255) between two 32x32 thumbnails. On the first real export true pairs were
 * 0.8 to 2.6 and different photos sent seconds apart were 8.8 or more.
 */
const MAX_THUMB_DIFFERENCE = 5;

export type SmallCopy = { small: ExportMessage; full: ExportMessage; difference: number };
type Shape = { message: ExportMessage; width: number; height: number; longSide: number };

async function shapeOf(message: ExportMessage, bytes: Buffer): Promise<Shape | null> {
  // Only the formats the store keeps ever reach sharp.
  if (photoFormat(bytes) === null) return null;
  try {
    const meta = await sharp(bytes, PHOTO_INPUT).metadata();
    // A full photo the store would refuse must not cost its small copy.
    if (!storableFormat(meta.format)) return null;
    const turned = (meta.orientation ?? 1) >= 5;
    const width = turned ? meta.height : meta.width;
    const height = turned ? meta.width : meta.height;
    return width && height ? { message, width, height, longSide: Math.max(width, height) } : null;
  } catch {
    return null;
  }
}

async function thumbOf(bytes: Buffer): Promise<Buffer | null> {
  if (photoFormat(bytes) === null) return null;
  try {
    return await sharp(bytes, PHOTO_INPUT).autoOrient().greyscale().resize(THUMB_SIDE, THUMB_SIDE, { fit: "fill" }).raw().toBuffer();
  } catch {
    return null;
  }
}

function thumbDifference(a: Buffer, b: Buffer): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

/**
 * The small copies among a client's photos, each with its full photo. `read` gives a photo's file, or null when it
 * cannot be read; `dayOf` gives its client-local date, as a pair split over midnight would lose the due day's check-in.
 * The closest pairs are taken first and each photo is used once, so a near-identical retake cannot take another's match.
 */
export async function findSmallCopies(
  photos: readonly ExportMessage[],
  read: (m: ExportMessage) => Buffer | null,
  dayOf: (m: ExportMessage) => string,
): Promise<SmallCopy[]> {
  const shapes: Shape[] = [];
  for (const m of [...photos].sort((a, b) => a.line - b.line)) {
    const bytes = read(m);
    const shape = bytes && (await shapeOf(m, bytes));
    if (shape) shapes.push(shape);
  }

  const thumbs = new Map<string, Buffer | null>();
  const thumb = async ({ message }: Shape) => {
    if (!thumbs.has(message.fingerprint)) {
      const bytes = read(message);
      thumbs.set(message.fingerprint, bytes && (await thumbOf(bytes)));
    }
    return thumbs.get(message.fingerprint) ?? null;
  };

  const candidates: SmallCopy[] = [];
  for (const [i, s] of shapes.entries()) {
    if (s.longSide > MAX_SMALL_LONG_SIDE) continue;
    for (const f of shapes.slice(i + 1)) {
      const gap = f.message.at.getTime() - s.message.at.getTime();
      if (gap < 0 || gap > WINDOW_MS) continue;
      if (f.longSide < s.longSide * MIN_SIZE_RATIO) continue;
      if (Math.abs(f.width / f.height - s.width / s.height) > MAX_ASPECT_DIFFERENCE) continue;
      if (dayOf(s.message) !== dayOf(f.message)) continue;
      // The sorter keeps one exact spelling of the client's name, so a full under another spelling would be lost too.
      if (s.message.sender !== f.message.sender) continue;
      // A caption on the small copy alone would be lost with it.
      if (s.message.text.trim() !== "" && s.message.text.trim() !== f.message.text.trim()) continue;
      const a = await thumb(s);
      const b = await thumb(f);
      const difference = a && b ? thumbDifference(a, b) : Infinity;
      if (difference <= MAX_THUMB_DIFFERENCE) candidates.push({ small: s.message, full: f.message, difference });
    }
  }

  const used = new Set<string>();
  const taken: SmallCopy[] = [];
  for (const c of candidates.sort((a, b) => a.difference - b.difference || a.small.line - b.small.line || a.full.line - b.full.line)) {
    if (used.has(c.small.fingerprint) || used.has(c.full.fingerprint)) continue;
    used.add(c.small.fingerprint);
    used.add(c.full.fingerprint);
    taken.push(c);
  }
  return taken;
}
