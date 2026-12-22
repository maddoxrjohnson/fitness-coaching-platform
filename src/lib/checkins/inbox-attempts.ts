/**
 * What `checkin_imports` says about earlier tries of a zip in the Check-in inbox, for `drive-inbox.ts`: how many failed
 * or were cut off in a row, how long to wait before the next one, and the reason the dashboard may show.
 */
import { desc, eq, inArray } from "drizzle-orm";
import { checkinImports } from "../../db/schema";
import type { Db } from "../../db/types";
import { redact } from "../sheets/google-api";
import type { DriveFile } from "./drive-client";

const FIRST_RETRY_MS = 15 * 60_000;
const MAX_RETRY_MS = 6 * 3_600_000;
/** Import attempts in a row cut off before they finished (the pass was killed) after which a zip is left alone. */
export const MAX_CUT_OFFS = 3;
/** The error of an attempt's record while it runs; left behind only when the pass is killed mid-import. */
export const CUT_OFF = "The import of this export was cut off before it finished.";
export const GIVEN_UP = `This export stopped the import ${MAX_CUT_OFFS} times before it finished, so it is no longer tried. Take it out of the inbox, or export the chat again.`;

/** The retry wait after `failures` imports in a row did not succeed (0 = no wait). */
export function retryWaitMs(failures: number): number {
  if (failures <= 0) return 0;
  return Math.min(FIRST_RETRY_MS * 2 ** (failures - 1), MAX_RETRY_MS);
}

/** Starts of the import's failure texts that carry no names (import.ts, import-photos.ts, zip.ts, export-parse.ts). */
const SAFE_REASONS = [
  "Set the phone time zone",
  "Nothing in this export matches",
  "The chat text file is too large",
  "The zip has no chat text file",
  "The zip has several text files",
  "Bad date or time",
  "Not a WhatsApp chat export",
  "A stored photo failed its check",
  "Writing photos to the photo store failed",
  "Saving the import failed",
  CUT_OFF,
  GIVEN_UP,
  "The export has more than ",
  "That client no longer exists",
  "The export is larger than 1 GB",
  // The rest of this one is a number of megabytes only (tooBigReason in drive-inbox.ts).
  "This export is over ",
  "Not a zip file",
  "ZIP64 archives are not supported",
  "Split zip archives are not supported",
  "The zip file is truncated or damaged",
];

/** Why an import did not succeed, fit for the status: anything after ": " (a zip entry name can carry a name) is cut. */
export function reasonOf(status: string, error: string | null): string {
  if (status === "needs_client") return "No client's WhatsApp name matches a sender in the export; set it on the client.";
  // Only the importer's own fixed texts are shown; zip errors can end with an entry name, which can carry a name.
  const text = error ?? "";
  if (!SAFE_REASONS.some((prefix) => text.startsWith(prefix))) return "The export could not be read; it may be damaged or not a WhatsApp chat export.";
  return redact(text.split(": ")[0]).slice(0, 200);
}

/**
 * How many imports of this file in a row, newest first, did not succeed, how many of those were cut off, when the last
 * one started, and why.
 */
export async function failuresInARow(db: Db, file: DriveFile): Promise<{ count: number; cutOffs: number; lastAt: Date | null; reason: string | null }> {
  const rows = await db
    .select({ status: checkinImports.status, zipSha256: checkinImports.zipSha256, startedAt: checkinImports.startedAt, error: checkinImports.error })
    .from(checkinImports)
    .where(eq(checkinImports.source, file.id))
    .orderBy(desc(checkinImports.startedAt))
    .limit(12);
  let count = 0;
  let cutOffs = 0;
  for (const r of rows) {
    // A changed file (new content under the same id) starts over.
    if (r.status === "imported" || (file.sha256 !== null && r.zipSha256 !== file.sha256)) break;
    count++;
    if (r.error === CUT_OFF) cutOffs++;
  }
  return count > 0
    ? { count, cutOffs, lastAt: rows[0].startedAt, reason: reasonOf(rows[0].status, rows[0].error) }
    : { count, cutOffs, lastAt: null, reason: null };
}

/** Of these zips, the ones whose last import was cut off (same content), to be tried after the others. */
export async function cutOffZips(db: Db, zips: readonly DriveFile[]): Promise<Set<string>> {
  if (zips.length === 0) return new Set();
  const last = await db
    .selectDistinctOn([checkinImports.source], { source: checkinImports.source, zipSha256: checkinImports.zipSha256, error: checkinImports.error })
    .from(checkinImports)
    .where(inArray(checkinImports.source, zips.map((z) => z.id)))
    .orderBy(checkinImports.source, desc(checkinImports.startedAt));
  const sha = new Map(zips.map((z) => [z.id, z.sha256]));
  // A zip Drive gives no sha256 for is taken as unchanged, as in failuresInARow.
  return new Set(last.filter((r) => r.error === CUT_OFF && (sha.get(r.source) ?? r.zipSha256) === r.zipSha256).map((r) => r.source));
}
