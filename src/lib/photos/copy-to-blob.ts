import { photos } from "../../db/schema";
import type { Db } from "../../db/types";
import { blobContentType, blobPaths, type BlobClient } from "./blob-store";
import { sha, type PhotoStore } from "./store";

export type CopyCounts = {
  /** Rows in the photos table. */
  rows: number;
  /** Of their files (two per row), the ones already in Blob with the recorded hash. The disk is not read for those. */
  alreadyInBlob: number;
  /** Of the others, the ones found on disk with the recorded hash. */
  onDisk: number;
  /** Files in neither place. */
  missingOnDisk: number;
  /** Files on disk whose bytes do not hash to the recorded value (never uploaded). */
  wrongOnDisk: number;
  /** Files still to upload (in a dry run), or that this run tried to upload. */
  toUpload: number;
  /** Of those, uploaded and read back from Blob with the recorded hash (always 0 in a dry run). */
  uploaded: number;
  /** Uploads that failed, or whose copy in Blob did not read back with the recorded hash. */
  failed: number;
};

/** True when the copy is complete: nothing missing or damaged, and nothing left to upload or failed. */
export const copyComplete = (c: CopyCounts, apply: boolean) =>
  c.missingOnDisk === 0 && c.wrongOnDisk === 0 && c.failed === 0 && (apply ? c.uploaded === c.toUpload : c.toUpload === 0);

const isMissing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === "ENOENT";

/**
 * Copies every photo's two files from the disk store to Blob under the same keys (scripts/copy-photos-to-blob.ts).
 * A file already in Blob with the hash its row records is left alone whatever the disk holds, so a second run uploads
 * nothing. Any other is read from disk and checked against that hash first. With `apply` each upload is read back and
 * hashed. Counts only.
 */
export async function copyPhotosToBlob(db: Db, disk: Pick<PhotoStore, "read">, blob: BlobClient, { apply }: { apply: boolean }): Promise<CopyCounts> {
  const rows = await db
    .select({ sha256: photos.sha256, ext: photos.ext, fileSha256: photos.fileSha256, viewSha256: photos.viewSha256 })
    .from(photos)
    .orderBy(photos.sha256);
  const out: CopyCounts = { rows: rows.length, alreadyInBlob: 0, onDisk: 0, missingOnDisk: 0, wrongOnDisk: 0, toUpload: 0, uploaded: 0, failed: 0 };
  for (const row of rows) {
    const keys = blobPaths(row.sha256, row.ext);
    for (const [size, pathname, want] of [
      ["full", keys.full, row.fileSha256],
      ["view", keys.view, row.viewSha256],
    ] as const) {
      const there = await blob.get(pathname);
      if (there && sha(there.bytes) === want) {
        out.alreadyInBlob += 1;
        continue;
      }
      let bytes: Buffer;
      try {
        bytes = await disk.read(row, size);
      } catch (e) {
        if (!isMissing(e)) throw e;
        out.missingOnDisk += 1;
        continue;
      }
      if (sha(bytes) !== want) {
        out.wrongOnDisk += 1;
        continue;
      }
      out.onDisk += 1;
      out.toUpload += 1;
      if (!apply) continue;
      try {
        await blob.put(pathname, bytes, blobContentType(pathname));
        const back = await blob.get(pathname);
        if (back && sha(back.bytes) === want) out.uploaded += 1;
        else out.failed += 1;
      } catch {
        out.failed += 1;
      }
    }
  }
  return out;
}
