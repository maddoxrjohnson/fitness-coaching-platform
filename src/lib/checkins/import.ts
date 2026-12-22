/**
 * Check-in import core: one chat-export zip in, check-ins, holding-tray items and photos in the database. Mechanical
 * only: the client is found by their WhatsApp name, photos are sorted by the schedule (`export-sort.ts`),
 * questionnaires are filled by fixed template matching. Nothing is guessed; anything uncertain is listed in the
 * import's review items.
 *
 * Order of work: photos are stored and verified first, outside the transaction (`import-photos.ts`); then one
 * transaction writes the rows (`import-rows.ts`). Any failure, before or inside the transaction, leaves the database as
 * it was apart from a `failed` import row. A message already stored keeps its placement for good (the coach may have
 * moved it); a later export only updates its text (only if the export is newer than the one that wrote it), fills a
 * photo that was missing, fills a questionnaire again from its stored text when matching has improved, and adds new
 * messages.
 */
import { createHash } from "node:crypto";
import { eq, inArray, isNotNull } from "drizzle-orm";
import { checkinImports, checkinMessages, clients, photos } from "../../db/schema";
import type { Db } from "../../db/types";
import type { PhotoStore } from "../photos/store";
import { listExceptions } from "./exceptions";
import { alignToStored, type ExportMessage, ExportParseError, type ParsedExport, parseExport } from "./export-parse";
import { sameName, sortExport, splitCaptionQuestionnaires } from "./export-sort";
import { findSmallCopies } from "./hd-copies";
import { photoFile, photoFileReader, storePhotos } from "./import-photos";
import { ClientGone, writeImportRows } from "./import-rows";
import { getImportSettings } from "./import-settings";
import { type ImportCounts, type ImportReviewItem, zeroCounts } from "./import-types";
import { isQuestionnaire } from "./questionnaire";
import { getClientTemplate } from "./questionnaire-store";
import { localDate } from "./schedule";
import { getSchedule } from "./schedule-store";
import { baseName, openZip, type ZipEntry, type ZipReader, ZipError } from "./zip";

type ImportStatus = "imported" | "needs_client" | "failed";

type ImportResult = {
  status: ImportStatus;
  importId: string;
  clientId: string | null;
  counts: ImportCounts;
  review: ImportReviewItem[];
  error?: string;
};

type ImportOptions = {
  /** The caller's label for the zip, e.g. a Drive file id. */
  source: string;
  /** When the export was made (e.g. the Drive file's creation time); it may move covered-until further. */
  exportedAt?: Date;
  now: Date;
};

const MAX_CHAT_BYTES = 50 * 1024 * 1024;
const NO_OVERLAP = "Nothing in this export matches the previous import; check the phone time zone and the client's WhatsApp name.";
const CLIENT_GONE = "That client no longer exists.";

/** The chat text entry: the only .txt, or the only one named like WhatsApp's chat file. */
function pickChatText(entries: readonly ZipEntry[]): ZipEntry | string {
  const txt = entries.filter((e) => /\.txt$/i.test(e.name));
  if (txt.length === 1) return txt[0];
  if (txt.length === 0) return "The zip has no chat text file";
  const named = txt.filter((e) => /^(_chat\.txt|WhatsApp Chat.*\.txt)$/i.test(baseName(e.name)));
  if (named.length === 1) return named[0];
  return "The zip has several text files and none is clearly the chat";
}

export async function importExport(
  db: Db,
  photoStore: PhotoStore,
  zip: Uint8Array,
  opts: ImportOptions,
): Promise<ImportResult> {
  const zipSha256 = createHash("sha256").update(zip).digest("hex");
  const row = {
    source: opts.source,
    zipSha256,
    startedAt: opts.now,
  };
  const failed = async (error: string, clientId: string | null = null, lastMessageAt: Date | null = null): Promise<ImportResult> => {
    const [r] = await db
      .insert(checkinImports)
      .values({ ...row, clientId, status: "failed", finishedAt: new Date(), exportLastMessageAt: lastMessageAt, counts: zeroCounts(), error })
      .returning({ id: checkinImports.id });
    return { status: "failed", importId: r.id, clientId, counts: zeroCounts(), review: [], error };
  };

  // 1. Settings, zip, chat text.
  const settings = await getImportSettings(db);
  if (!settings) return failed("Set the phone time zone and your WhatsApp name first");
  let archive: ZipReader;
  let parsed: ParsedExport;
  try {
    archive = openZip(zip);
    const chat = pickChatText(archive.entries);
    if (typeof chat === "string") return failed(chat);
    if (chat.size > MAX_CHAT_BYTES) return failed("The chat text file is too large");
    parsed = parseExport(archive.read(chat.name).toString("utf8"), { phoneTimeZone: settings.phoneTimeZone, dateOrder: settings.dateOrder });
  } catch (e) {
    if (e instanceof ZipError || e instanceof ExportParseError) return failed(e.message);
    throw e;
  }

  // 2. The client: the one whose WhatsApp name matches a sender other than the coach.
  const senders = parsed.senders.filter((s) => !settings.coachNames.some((c) => sameName(c, s)));
  const named = await db
    .select({ id: clients.id, whatsappName: clients.whatsappName, timezone: clients.timezone })
    .from(clients)
    .where(isNotNull(clients.whatsappName));
  const matched = named.filter((c) => senders.some((s) => sameName(s, c.whatsappName!)));
  if (matched.length !== 1) {
    const review: ImportReviewItem[] = [{ kind: "client_not_matched", senders, clientIds: matched.map((c) => c.id) }];
    const [r] = await db
      .insert(checkinImports)
      .values({ ...row, status: "needs_client", finishedAt: new Date(), exportLastMessageAt: parsed.lastMessageAt, counts: zeroCounts(), review })
      .returning({ id: checkinImports.id });
    return { status: "needs_client", importId: r.id, clientId: null, counts: zeroCounts(), review };
  }
  const client = matched[0];
  const clientId = client.id;
  const isClients = (m: ExportMessage) => m.sender !== null && sameName(m.sender, client.whatsappName!);
  const storedRows = await db
    .select({ fingerprint: checkinMessages.fingerprint, photoSha256: checkinMessages.photoSha256, sentAt: checkinMessages.sentAt, text: checkinMessages.text })
    .from(checkinMessages)
    .where(eq(checkinMessages.clientId, clientId));
  const storedFps = new Set(storedRows.map((r) => r.fingerprint));
  // Header times may be a second off from the export that was imported (`alignToStored`). Over every message, small
  // copies included: each reading counts over all of them, as the import that stored them did.
  parsed = alignToStored(parsed, new Map(storedRows.map((r) => [r.fingerprint, r.text])));
  const lastMessageAt = parsed.lastMessageAt!;

  // 3. Small copies of HD photos go before sorting, so they count for nothing and are never stored. The parser set the
  // fingerprints (aligned above), so dropping these does not change the kept messages'.
  const readFile = photoFileReader(archive);
  const smallCopies = await findSmallCopies(
    parsed.messages.filter((m) => m.attachment?.kind === "photo" && isClients(m)),
    (m) => {
      const bytes = readFile(photoFile(m));
      return typeof bytes === "string" ? null : bytes;
    },
    (m) => localDate(m.at, client.timezone),
    photoFile,
  );
  const dropped = new Set(smallCopies.map((c) => c.small.fingerprint));
  parsed = { ...parsed, messages: parsed.messages.filter((m) => !dropped.has(m.fingerprint)) };

  // 4. Sort with the client's schedule, moved days and current template.
  const template = await getClientTemplate(db, clientId);
  const exceptions = await listExceptions(db, clientId, "0001-01-01");
  const matchesTemplate = (t: string) => (template ? isQuestionnaire(template.fields, t) : false);
  // A questionnaire sent as a photo's caption becomes its own message, and one already stored stays one whatever the
  // template says now, so its edits still arrive. The sorter places only those that match the current template.
  parsed = splitCaptionQuestionnaires(parsed, client.whatsappName!, matchesTemplate, storedFps);
  const sorted = sortExport({
    export: parsed,
    clientName: client.whatsappName!,
    coachNames: settings.coachNames,
    schedule: { timezone: client.timezone, rules: await getSchedule(db, clientId) },
    exceptions,
    isQuestionnaire: matchesTemplate,
  });

  if (sharesNothing(parsed.messages.filter(isClients), storedRows)) return failed(NO_OVERLAP, clientId, lastMessageAt);

  // 5. Photos, outside the transaction: verify what is stored, store what is new, then verify everything.
  const storedSha = new Map(storedRows.map((r) => [r.fingerprint, r.photoSha256]));
  const knownShas = [...new Set(storedRows.flatMap((r) => (r.photoSha256 ? [r.photoSha256] : [])))];
  const photoRows =
    knownShas.length > 0 ? await db.select().from(photos).where(inArray(photos.sha256, knownShas)) : [];
  const photoBySha = new Map(photoRows.map((p) => [p.sha256, p]));

  const kept = [
    ...sorted.checkins.flatMap((c) => c.photos),
    ...sorted.tray.filter((t) => t.message.attachment?.kind === "photo").map((t) => t.message),
  ];
  const stored = await storePhotos(photoStore, kept, readFile, (m) => photoBySha.get(storedSha.get(m.fingerprint) ?? ""));
  if ("failure" in stored) return failed(stored.failure, clientId, lastMessageAt);

  // 6. One transaction for every row.
  try {
    const written = await writeImportRows(db, {
      row,
      client,
      parsed,
      sorted,
      template,
      matchesTemplate,
      stored,
      smallCopies,
      review: [...sorted.review, ...(template ? [] : [{ kind: "no_template" as const }]), ...stored.review],
      exportedAt: opts.exportedAt,
      now: opts.now,
    });
    return { status: "imported", clientId, ...written };
  } catch (e) {
    if (e instanceof ClientGone) return failed(CLIENT_GONE, null, lastMessageAt);
    const code = (e as { code?: unknown; cause?: { code?: unknown } }).code ?? (e as { cause?: { code?: unknown } }).cause?.code;
    return failed(`Saving the import failed${typeof code === "string" ? ` (database error ${code})` : ""}; nothing was written`, clientId, lastMessageAt);
  }
}

/**
 * Whether an export overlaps the stored messages in time and yet has none of them. Fingerprints carry the send instant
 * and sender, so a wrong phone zone or a renamed contact would import the whole history again as new messages. An
 * export wholly before or after the stored range (e.g. an older one after a phone restore) may share none.
 */
function sharesNothing(fromClient: readonly ExportMessage[], stored: readonly { fingerprint: string; sentAt: Date }[]): boolean {
  if (stored.length === 0 || fromClient.length === 0) return false;
  const newestStored = stored.reduce((t, r) => Math.max(t, r.sentAt.getTime()), -Infinity);
  const oldestStored = stored.reduce((t, r) => Math.min(t, r.sentAt.getTime()), Infinity);
  const earliest = fromClient.reduce((t, m) => Math.min(t, m.at.getTime()), Infinity);
  const latest = fromClient.reduce((t, m) => Math.max(t, m.at.getTime()), -Infinity);
  if (earliest >= newestStored || latest < oldestStored) return false;
  const fingerprints = new Set(stored.map((r) => r.fingerprint));
  return !fromClient.some((m) => fingerprints.has(m.fingerprint));
}
