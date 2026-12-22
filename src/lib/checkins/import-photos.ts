/**
 * The photo step of the check-in import (`import.ts`), run before its transaction: every photo the import keeps is
 * checked in the photo store, or written to it from the zip, and all of them are verified before any row is written.
 */
import { MAX_INPUT_BYTES, PhotoError, type PhotoRef, type PhotoStore, type StoredPhoto } from "../photos/store";
import type { ExportMessage } from "./export-parse";
import type { ImportReviewItem } from "./import-types";
import { baseName, type ZipEntry, type ZipReader, ZipError } from "./zip";

/** The name of the file a message's photo is in, whatever folder of the zip that is. */
export const photoFile = (m: ExportMessage): string => baseName(m.attachment!.name);

/** Reads a photo's file out of the zip by its name: the bytes, or why there are none. */
type ReadPhotoFile = (name: string) => Buffer | string;

export function photoFileReader(archive: ZipReader): ReadPhotoFile {
  const byName = new Map<string, ZipEntry | null>(); // null: several entries share the name
  for (const e of archive.entries) {
    const name = baseName(e.name);
    byName.set(name, byName.has(name) ? null : e);
  }
  return (name) => {
    const entry = byName.get(name);
    if (entry === undefined) return "missing_from_zip";
    if (entry === null) return "several files in the zip have this name";
    if (entry.size > MAX_INPUT_BYTES) return "photo is larger than 50 MB";
    try {
      return archive.read(entry.name);
    } catch (e) {
      if (e instanceof ZipError) return "the file is damaged in the zip";
      throw e;
    }
  };
}

export type StoredPhotos = {
  /** By sha256: the photos read from this export, whose rows the import writes. */
  puts: ReadonlyMap<string, StoredPhoto>;
  /** How many of those were not in the store yet. */
  added: number;
  /** Message fingerprint -> sha256, for messages without a stored photo. */
  photoFor: ReadonlyMap<string, string>;
  /** Message fingerprint -> why its photo could not be stored. */
  problems: ReadonlyMap<string, string>;
  review: ImportReviewItem[];
};

/**
 * Stores and verifies the photos of `kept`. `known` is the photo a message already stored has. A photo that cannot be
 * read or stored is a problem to review; a store that fails (its disk or Blob), or a photo that does not verify, is a
 * `failure`: the whole import then fails before any row is written.
 */
export async function storePhotos(
  photoStore: PhotoStore,
  kept: readonly ExportMessage[],
  readFile: ReadPhotoFile,
  known: (m: ExportMessage) => PhotoRef | undefined,
): Promise<StoredPhotos | { failure: string }> {
  const puts = new Map<string, StoredPhoto>();
  let added = 0;
  const photoFor = new Map<string, string>();
  const problems = new Map<string, string>();
  const review: ImportReviewItem[] = [];
  const referenced = new Map<string, PhotoRef>();
  const checked = new Set<string>(); // stored shas whose files have been checked
  const healthy = new Set<string>(); // stored shas that verified or were rewritten from this export
  const damaged = new Map<string, string>(); // stored sha -> a message fingerprint, until repaired

  const storeFile = async (name: string): Promise<StoredPhoto | string> => {
    const bytes = readFile(name);
    if (typeof bytes === "string") return bytes;
    try {
      return await photoStore.put(bytes);
    } catch (e) {
      if (e instanceof PhotoError) return e.message;
      throw e;
    }
  };
  // Each zip entry is read and stored once, however many messages name it (a crafted export can name one many times).
  const stored = new Map<string, StoredPhoto | string>();
  const putFromZip = async (m: ExportMessage): Promise<StoredPhoto | string> => {
    const name = photoFile(m);
    let p = stored.get(name);
    if (p === undefined) {
      p = await storeFile(name);
      stored.set(name, p);
    }
    if (typeof p === "string") return p;
    if (!p.alreadyStored && !puts.has(p.sha256)) added++;
    puts.set(p.sha256, p);
    return p;
  };

  try {
    for (const m of kept) {
      const ref = known(m);
      if (ref) {
        const sha = ref.sha256;
        if (healthy.has(sha)) continue;
        if (!checked.has(sha)) {
          checked.add(sha);
          if ((await photoStore.verify(ref)).ok) {
            healthy.add(sha);
            if (!referenced.has(sha)) referenced.set(sha, ref);
            continue;
          }
        }
        // Damaged or missing on disk: write it again from this message's file, if this export has it.
        const repaired = await putFromZip(m);
        if (typeof repaired !== "string" && repaired.sha256 === sha) {
          healthy.add(sha);
          damaged.delete(sha);
          referenced.set(sha, repaired);
        } else {
          // Same file name but different bytes: nothing references that photo, so no row is written for it.
          if (typeof repaired !== "string" && !referenced.has(repaired.sha256) && puts.delete(repaired.sha256) && !repaired.alreadyStored) {
            added--;
          }
          if (!damaged.has(sha)) damaged.set(sha, m.fingerprint);
        }
        continue;
      }
      const r = await putFromZip(m);
      if (typeof r === "string") {
        problems.set(m.fingerprint, r);
        review.push({ kind: "photo_problem", line: m.line, attachment: m.attachment!.name, problem: r });
      } else {
        photoFor.set(m.fingerprint, r.sha256);
        referenced.set(r.sha256, r);
      }
    }
    // A stored photo this export cannot rewrite stays listed for review; it does not block the import.
    for (const [sha, fingerprint] of damaged) {
      if (!healthy.has(sha) && !puts.has(sha)) review.push({ kind: "stored_photo_damaged", fingerprint, sha256: sha });
    }
    for (const ref of referenced.values()) {
      const v = await photoStore.verify(ref);
      if (!v.ok) return { failure: `A stored photo failed its check (${v.problem}); nothing was imported` };
    }
  } catch (e) {
    const code = (e as { code?: unknown }).code;
    return { failure: `Writing photos to the photo store failed${typeof code === "string" ? ` (${code})` : ""}; nothing was imported` };
  }
  return { puts, added, photoFor, problems, review };
}
