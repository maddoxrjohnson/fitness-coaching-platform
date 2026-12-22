/** What an import counts and lists for the coach; shared by its steps (`import.ts`, `import-photos.ts`, `import-rows.ts`). */
import type { ReviewItem } from "./export-sort";

export type ImportCounts = {
  /** Rows, so a photo with a questionnaire as its caption adds two: one photo and one questionnaire. */
  messagesNew: number;
  messagesUpdated: number;
  photosStored: number;
  /** Small copies of WhatsApp HD photos left out (`hd-copies.ts`). Counted on every import of the export. */
  smallCopiesSkipped: number;
  checkinsNew: number;
  trayNew: number;
  photoProblems: number;
};

export type ImportReviewItem =
  | ReviewItem
  | { kind: "photo_problem"; line: number; attachment: string; problem: string }
  /** A photo stored by an earlier import fails its check and this export does not have the file to rewrite it. */
  | { kind: "stored_photo_damaged"; fingerprint: string; sha256: string }
  /** The client has no questionnaire template, so no message was taken as a questionnaire. */
  | { kind: "no_template" }
  /** No client's WhatsApp name matches a sender (or several clients do); `senders` leaves out the coach. */
  | { kind: "client_not_matched"; senders: string[]; clientIds: string[] };

export const zeroCounts = (): ImportCounts => ({
  messagesNew: 0,
  messagesUpdated: 0,
  photosStored: 0,
  smallCopiesSkipped: 0,
  checkinsNew: 0,
  trayNew: 0,
  photoProblems: 0,
});
