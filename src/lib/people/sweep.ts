import { count, inArray } from "drizzle-orm";
import { photos } from "../../db/schema";
import type { Db } from "../../db/types";
import type { PhotoExt, PhotoStore } from "../photos/store";

/** Files changed this recently are left alone: an import writes a photo's files before its row is committed. */
export const SWEEP_MIN_AGE_MS = 60 * 60 * 1000;

type SweepResult = {
  /** Photo files (full or viewer copy) with no photos row. */
  photoFiles: number;
  /** Of those, removed now (always 0 without `apply`). */
  removed: number;
  /** Of those, still there because removing them failed. */
  notRemoved: number;
  /**
   * Files that would count but were changed within the last hour, so were not looked at further. A photo's two files
   * count together: both are here when either was changed within the hour, found so when listing or when removing.
   */
  skippedRecent: number;
  /**
   * Why nothing is removed, even with `apply`: the photo folder and the database look as if they do not belong
   * together. Null when the sweep may go ahead.
   */
  refused: string | null;
};

/** Over this share of the photo files with no row (and over MAX_QUIET_ORPHANS of them), the sweep refuses to remove. */
const MAX_ORPHAN_SHARE = 0.5;
const MAX_QUIET_ORPHANS = 10;
const MISMATCH =
  "Nothing was removed: too many photo files have no record in the database, so the database and the photo folder may not belong together. Check which database the app is using.";

type PhotoFile = { key: string; ext: PhotoExt; kind: "full" | "view" };

const chunks = <T>(xs: T[], n = 500): T[][] => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

/**
 * Finds the files a "Delete this person" could not remove: photo files in the store (disk or Blob) with no photos row.
 * A file changed within SWEEP_MIN_AGE_MS is skipped. With `apply` the found files are removed through the store, both
 * files of a photo at once; without it nothing changes. Returns counts only, never names.
 */
export async function sweepOrphanFiles(
  db: Db,
  opts: { photoStore: Pick<PhotoStore, "list" | "remove">; now?: Date; apply: boolean },
): Promise<SweepResult> {
  const now = (opts.now ?? new Date()).getTime();
  const out: SweepResult = { photoFiles: 0, removed: 0, notRemoved: 0, skippedRecent: 0, refused: null };

  // A photo is recent when either of its files is: an import may be using it before its row commits.
  const listed = new Map<string, { files: PhotoFile[]; recent: boolean }>();
  for await (const f of opts.photoStore.list()) {
    const entry = listed.get(f.sha256) ?? { files: [], recent: false };
    entry.files.push({ key: f.sha256, ext: f.ext, kind: f.kind });
    if (now - f.changedAt.getTime() < SWEEP_MIN_AGE_MS) entry.recent = true;
    listed.set(f.sha256, entry);
  }
  const photoFiles: PhotoFile[] = [];
  for (const { files, recent } of listed.values()) {
    if (recent) out.skippedRecent += files.length;
    else photoFiles.push(...files);
  }
  const known = new Set<string>();
  for (const part of chunks([...new Set(photoFiles.map((f) => f.key))])) {
    for (const r of await db.select({ sha: photos.sha256 }).from(photos).where(inArray(photos.sha256, part))) known.add(r.sha);
  }
  const orphanPhotos = photoFiles.filter((f) => !known.has(f.key));
  out.photoFiles = orphanPhotos.length;
  // Pointed at the wrong database (an empty one, or another copy), nearly every photo would look orphaned.
  const [rows] = await db.select({ n: count() }).from(photos);
  if (orphanPhotos.length > 0 && ((rows?.n ?? 0) === 0 || (orphanPhotos.length > MAX_QUIET_ORPHANS && orphanPhotos.length > MAX_ORPHAN_SHARE * photoFiles.length))) {
    out.refused = MISMATCH;
  }

  if (opts.apply && !out.refused) {
    // A photo's files go together through the store, which looks at their age again: a photo an import touched since
    // the listing is left, and its files move from photoFiles to skippedRecent.
    const byPhoto = new Map<string, PhotoFile[]>();
    for (const f of orphanPhotos) byPhoto.set(f.key, [...(byPhoto.get(f.key) ?? []), f]);
    for (const [sha256, files] of byPhoto) {
      const exts = new Set(files.filter((f) => f.kind === "full").map((f) => f.ext));
      try {
        let removed = true;
        for (const ext of exts.size > 0 ? exts : new Set<PhotoExt>(["jpg"])) {
          if (!(await opts.photoStore.remove({ sha256, ext }, { minAgeMs: SWEEP_MIN_AGE_MS, now: new Date(now) }))) removed = false;
        }
        if (removed) out.removed += files.length;
        else {
          out.photoFiles -= files.length;
          out.skippedRecent += files.length;
        }
      } catch {
        out.notRemoved += files.length;
      }
    }
  }
  return out;
}
