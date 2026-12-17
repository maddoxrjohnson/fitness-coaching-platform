import { auditLog, coachSettings } from "../../db/schema";
import type { Db } from "../../db/types";
import { FILES_KEY, GOOGLE_FILE_FIELDS, type GoogleFiles, getGoogleFiles } from "./store";

export type FieldStatus = "missing" | "new" | "same" | "would change";
export type ImportReport = { fields: Record<(typeof GOOGLE_FILE_FIELDS)[number], FieldStatus>; written: boolean };

/**
 * Copies the local Google ids (`diskGoogleFiles`) into coach_settings `google_files`. A field not on disk is "missing"
 * and keeps whatever the database holds; "new" and "would change" are written only with `apply`. Running it again
 * reports every field "same" (or "missing"). The audit row names the changed fields only, never an id or address.
 */
export async function importGoogleFiles(db: Db, disk: GoogleFiles, o: { apply: boolean; now: Date }): Promise<ImportReport> {
  return db.transaction(async (tx) => {
    const current = await getGoogleFiles(tx);
    const fields = {} as ImportReport["fields"];
    const next: GoogleFiles = { ...current };
    const changed: string[] = [];
    for (const f of GOOGLE_FILE_FIELDS) {
      const value = disk[f];
      if (!value) fields[f] = "missing";
      else if (current[f] === undefined) fields[f] = "new";
      else fields[f] = current[f] === value ? "same" : "would change";
      if (value && current[f] !== value) {
        next[f] = value;
        changed.push(f);
      }
    }
    if (!o.apply || changed.length === 0) return { fields, written: false };
    await tx
      .insert(coachSettings)
      .values({ key: FILES_KEY, value: next, updatedAt: o.now })
      .onConflictDoUpdate({ target: coachSettings.key, set: { value: next, updatedAt: o.now } });
    await tx.insert(auditLog).values({ at: o.now, action: "settings.google_files", entity: "site", meta: { changed } });
    return { fields, written: true };
  });
}

