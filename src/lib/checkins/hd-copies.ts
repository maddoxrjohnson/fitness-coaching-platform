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

/**
 * The most photos after a small copy, within the window, that are looked at for its full photo. A real pair is next to
 * each other; this keeps a crafted export (thousands of photo lines at one time) from making the pairing quadratic.
 */
export const MAX_PAIR_SCAN = 50;

export type SmallCopy = { small: ExportMessage; full: ExportMessage; difference: number };
type Size = { width: number; height: number; longSide: number };
type Shape = Size & { message: ExportMessage };

async function sizeOf(bytes: Buffer): Promise<Size | null> {
  // Only the formats the store keeps ever reach sharp.
  if (photoFormat(bytes) === null) return null;
  try {
    const meta = await sharp(bytes, PHOTO_INPUT).metadata();
    // A full photo the store would refuse must not cost its small copy.
    if (!storableFormat(meta.format)) return null;
    const turned = (meta.orientation ?? 1) >= 5;
    const width = turned ? meta.height : meta.width;
    const height = turned ? meta.width : meta.height;
    return width && height ? { width, height, longSide: Math.max(width, height) } : null;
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
 * `fileOf` names the file a message's photo is in (default its fingerprint): messages that share one are read and
 * measured once.
 */
export async function findSmallCopies(
  photos: readonly ExportMessage[],
  read: (m: ExportMessage) => Buffer | null,
  dayOf: (m: ExportMessage) => string,
  fileOf: (m: ExportMessage) => string = (m) => m.fingerprint,
): Promise<SmallCopy[]> {
  const sizes = new Map<string, Size | null>();
  const shapes: Shape[] = [];
  for (const m of [...photos].sort((a, b) => a.line - b.line)) {
    const file = fileOf(m);
    if (!sizes.has(file)) {
      const bytes = read(m);
      sizes.set(file, bytes && (await sizeOf(bytes)));
    }
    const size = sizes.get(file);
    if (size) shapes.push({ ...size, message: m });
  }

  const thumbs = new Map<string, Buffer | null>();
  const thumb = async ({ message }: Shape) => {
    const file = fileOf(message);
    if (!thumbs.has(file)) {
      const bytes = read(message);
      thumbs.set(file, bytes && (await thumbOf(bytes)));
    }
    return thumbs.get(file) ?? null;
  };
  const days = new Map<ExportMessage, string>();
  const day = (m: ExportMessage) => {
    if (!days.has(m)) days.set(m, dayOf(m));
    return days.get(m)!;
  };

  // In send order (file order on a tie), so a small copy's full photos are the ones just after it, up to the window.
  const byTime = [...shapes].sort((a, b) => a.message.at.getTime() - b.message.at.getTime() || a.message.line - b.message.line);
  const candidates: SmallCopy[] = [];
  for (const [i, s] of byTime.entries()) {
    if (s.longSide > MAX_SMALL_LONG_SIDE) continue;
    const end = Math.min(byTime.length, i + 1 + MAX_PAIR_SCAN);
    for (let j = i + 1; j < end; j++) {
      const f = byTime[j];
      const gap = f.message.at.getTime() - s.message.at.getTime();
      if (gap > WINDOW_MS) break;
      // The full photo comes after its small copy in the file too.
      if (f.message.line < s.message.line) continue;
      if (f.longSide < s.longSide * MIN_SIZE_RATIO) continue;
      if (Math.abs(f.width / f.height - s.width / s.height) > MAX_ASPECT_DIFFERENCE) continue;
      if (day(s.message) !== day(f.message)) continue;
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
