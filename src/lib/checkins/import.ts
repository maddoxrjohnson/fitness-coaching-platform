/**
 * Check-in import core: one chat-export zip in, check-ins,
 * holding-tray items and photos in the database. Mechanical only: the client is found by their WhatsApp name,
 * photos are sorted by the schedule (`export-sort.ts`), questionnaires are filled by fixed template matching.
 * Nothing is guessed; anything uncertain is listed in the import's review items.
 *
 * Order of work: photos are stored and verified first, outside the transaction; then one transaction writes the
 * rows. Any failure, before or inside the transaction, leaves the database as it was apart from a `failed` import
 * row. A message already stored keeps its placement for good (the coach may have moved it); a later export only
 * updates its text (only if the export is newer than the one that wrote it), fills a photo that was missing, fills
 * a questionnaire again from its stored text when matching has improved, and adds new messages.
 */
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { eq, inArray, isNotNull, sql } from "drizzle-orm";
import { auditLog, checkinImports, checkinMessages, checkins, clients, photos } from "../../db/schema";
import type { Db } from "../../db/types";
import { MAX_INPUT_BYTES, PhotoError, type PhotoRef, type PhotoStore, type StoredPhoto } from "../photos/store";
import { refreshCheckins } from "./checkin-refresh";
import { listExceptions } from "./exceptions";
import { alignToStored, type ExportMessage, ExportParseError, type ParsedExport, parseExport } from "./export-parse";
import { type ReviewItem, sameName, sortExport, sourceFingerprint, splitCaptionQuestionnaires, type TrayItem } from "./export-sort";
import { findSmallCopies } from "./hd-copies";
import { getImportSettings } from "./import-settings";
import { MAX_MESSAGE_CHARS, fillQuestionnaire, isQuestionnaire } from "./questionnaire";
import { getClientTemplate, getVersion } from "./questionnaire-store";
import { localDate, weekOneDate } from "./schedule";
import { getSchedule } from "./schedule-store";
import { openZip, type ZipEntry, type ZipReader, ZipError } from "./zip";

export type ImportStatus = "imported" | "needs_client" | "failed";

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

export type ImportResult = {
  status: ImportStatus;
  importId: string;
  clientId: string | null;
  counts: ImportCounts;
  review: ImportReviewItem[];
  error?: string;
};

export type ImportOptions = {
  /** The caller's label for the zip, e.g. a Drive file id. */
  source: string;
  /** When the export was made (e.g. the Drive file's creation time); it may move covered-until further. */
  exportedAt?: Date;
  now: Date;
};

const MAX_CHAT_BYTES = 50 * 1024 * 1024;
const MISSING_FROM_ZIP = "missing_from_zip";
const NO_OVERLAP = "Nothing in this export matches the previous import; check the phone time zone and the client's WhatsApp name.";
const CLIENT_GONE = "That client no longer exists.";

class ClientGone extends Error {}

const zeroCounts = (): ImportCounts => ({
  messagesNew: 0,
  messagesUpdated: 0,
  photosStored: 0,
  smallCopiesSkipped: 0,
  checkinsNew: 0,
  trayNew: 0,
  photoProblems: 0,
});

const baseName = (name: string) => name.slice(name.lastIndexOf("/") + 1);
const bySend = (a: ExportMessage, b: ExportMessage) => a.at.getTime() - b.at.getTime() || a.line - b.line;
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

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
    const text = archive.read(chat.name).toString("utf8").replace(/^﻿/, "");
    parsed = parseExport(text, { phoneTimeZone: settings.phoneTimeZone, dateOrder: settings.dateOrder });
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
  const storedRows = await db
    .select({ fingerprint: checkinMessages.fingerprint, photoSha256: checkinMessages.photoSha256, sentAt: checkinMessages.sentAt, text: checkinMessages.text })
    .from(checkinMessages)
    .where(eq(checkinMessages.clientId, clientId));
  const storedFps = new Set(storedRows.map((r) => r.fingerprint));
  // Header times may be a second off from the export that was imported (`alignToStored`). Over every message, small
  // copies included: each reading counts over all of them, as the import that stored them did.
  parsed = alignToStored(parsed, new Map(storedRows.map((r) => [r.fingerprint, r.text])));
  const lastMessageAt = parsed.lastMessageAt!;
  const byBase = new Map<string, ZipEntry | null>(); // null: several entries share the name
  for (const e of archive.entries) {
    const b = baseName(e.name);
    byBase.set(b, byBase.has(b) ? null : e);
  }
  // 3. Small copies of HD photos go before sorting, so they count for nothing and are never stored. The parser set the
  // fingerprints (aligned above), so dropping these does not change the kept messages'.
  const clientPhotos = parsed.messages.filter((m) => m.attachment?.kind === "photo" && m.sender !== null && sameName(m.sender, client.whatsappName!));
  const smallCopies = await findSmallCopies(
    clientPhotos,
    (m) => {
      const entry = byBase.get(baseName(m.attachment!.name));
      if (!entry || entry.size > MAX_INPUT_BYTES) return null;
      try {
        return archive.read(entry.name);
      } catch (e) {
        if (e instanceof ZipError) return null;
        throw e;
      }
    },
    (m) => localDate(m.at, client.timezone),
    (m) => baseName(m.attachment!.name),
  );
  const dropped = new Set(smallCopies.map((c) => c.small.fingerprint));
  parsed = { ...parsed, messages: parsed.messages.filter((m) => !dropped.has(m.fingerprint)) };

  // 4. Sort with the client's schedule, moved days and current template.
  const template = await getClientTemplate(db, clientId);
  const exceptions = (await listExceptions(db, clientId, "0001-01-01")).map((e) => ({
    originalDate: e.originalDate,
    newDate: e.newDate,
    ...(e.deadlineHour !== null ? { deadlineHour: e.deadlineHour } : {}),
  }));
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

  // 5. Photos, outside the transaction: verify what is stored, store what is new, then verify everything.
  const counts = { ...zeroCounts(), smallCopiesSkipped: smallCopies.length };
  const review: ImportReviewItem[] = [...sorted.review];
  if (!template) review.push({ kind: "no_template" });

  // Fingerprints carry the send instant and sender, so a wrong phone zone or a renamed contact would import the
  // whole history again as new messages. An export that overlaps the stored messages in time must share some.
  // (An export wholly before or after the stored range, e.g. an older one after a phone restore, shares none.)
  if (storedRows.length > 0) {
    const fromClient = parsed.messages.filter((m) => m.sender !== null && sameName(m.sender, client.whatsappName!));
    const newestStored = storedRows.reduce((t, r) => Math.max(t, r.sentAt.getTime()), -Infinity);
    const oldestStored = storedRows.reduce((t, r) => Math.min(t, r.sentAt.getTime()), Infinity);
    const earliest = fromClient.reduce((t, m) => Math.min(t, m.at.getTime()), Infinity);
    const latest = fromClient.reduce((t, m) => Math.max(t, m.at.getTime()), -Infinity);
    const overlaps = earliest < newestStored && latest >= oldestStored;
    if (fromClient.length > 0 && overlaps && !fromClient.some((m) => storedFps.has(m.fingerprint))) {
      return failed(NO_OVERLAP, clientId, parsed.lastMessageAt);
    }
  }
  const storedSha = new Map(storedRows.map((r) => [r.fingerprint, r.photoSha256]));
  const knownShas = [...new Set(storedRows.flatMap((r) => (r.photoSha256 ? [r.photoSha256] : [])))];
  const photoRows =
    knownShas.length > 0 ? await db.select().from(photos).where(inArray(photos.sha256, knownShas)) : [];
  const photoBySha = new Map(photoRows.map((p) => [p.sha256, p]));

  const puts = new Map<string, StoredPhoto>();
  const photoFor = new Map<string, string>(); // message fingerprint -> sha256, for messages without a stored photo
  const problems = new Map<string, string>();
  const referenced = new Map<string, PhotoRef>();
  const checked = new Set<string>(); // stored shas whose files have been checked
  const healthy = new Set<string>(); // stored shas that verified or were rewritten from this export
  const damaged = new Map<string, string>(); // stored sha -> a message fingerprint, until repaired

  // Each zip entry is read and stored once, however many messages name it (a crafted export can name one many times).
  const stored = new Map<string, StoredPhoto | string>();
  const storeEntry = async (name: string): Promise<StoredPhoto | string> => {
    const entry = byBase.get(name);
    if (entry === undefined) return MISSING_FROM_ZIP;
    if (entry === null) return "several files in the zip have this name";
    if (entry.size > MAX_INPUT_BYTES) return "photo is larger than 50 MB";
    let bytes: Buffer;
    try {
      bytes = archive.read(entry.name);
    } catch (e) {
      if (e instanceof ZipError) return "the file is damaged in the zip";
      throw e;
    }
    try {
      return await photoStore.put(bytes);
    } catch (e) {
      if (e instanceof PhotoError) return e.message;
      throw e;
    }
  };
  const putFromZip = async (m: ExportMessage): Promise<StoredPhoto | string> => {
    const name = baseName(m.attachment!.name);
    let p = stored.get(name);
    if (p === undefined) {
      p = await storeEntry(name);
      stored.set(name, p);
    }
    if (typeof p === "string") return p;
    if (!p.alreadyStored && !puts.has(p.sha256)) counts.photosStored++;
    puts.set(p.sha256, p);
    return p;
  };

  // A disk or store failure (not a bad photo) fails the whole import before any row is written.
  try {
    const keptPhotos = [
      ...sorted.checkins.flatMap((c) => c.photos),
      ...sorted.tray.filter((t) => t.message.attachment?.kind === "photo").map((t) => t.message),
    ];
    for (const m of keptPhotos) {
      const known = photoBySha.get(storedSha.get(m.fingerprint) ?? "");
      if (known) {
        const sha = known.sha256;
        if (healthy.has(sha)) continue;
        if (!checked.has(sha)) {
          checked.add(sha);
          const ref: PhotoRef = { sha256: sha, ext: known.ext, fileSha256: known.fileSha256, viewSha256: known.viewSha256 };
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
            counts.photosStored--;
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
    counts.photoProblems = problems.size;
    // A stored photo this export cannot rewrite stays listed for review; it does not block the import.
    for (const [sha, fingerprint] of damaged) {
      if (!healthy.has(sha) && !puts.has(sha)) review.push({ kind: "stored_photo_damaged", fingerprint, sha256: sha });
    }
    for (const ref of referenced.values()) {
      const v = await photoStore.verify(ref);
      if (!v.ok) return failed(`A stored photo failed its check (${v.problem}); nothing was imported`, clientId, parsed.lastMessageAt);
    }
  } catch (e) {
    const code = (e as { code?: unknown }).code;
    return failed(`Writing photos to the photo store failed${typeof code === "string" ? ` (${code})` : ""}; nothing was imported`, clientId, parsed.lastMessageAt);
  }

  // 6. One transaction for every row.
  let importId: string;
  try {
    importId = await writeRows();
  } catch (e) {
    if (e instanceof ClientGone) return failed(CLIENT_GONE, null, parsed.lastMessageAt);
    const code = (e as { code?: unknown; cause?: { code?: unknown } }).code ?? (e as { cause?: { code?: unknown } }).cause?.code;
    return failed(`Saving the import failed${typeof code === "string" ? ` (database error ${code})` : ""}; nothing was written`, clientId, parsed.lastMessageAt);
  }
  return { status: "imported", importId, clientId, counts, review };

  async function writeRows(): Promise<string> {
    return db.transaction(async (tx) => {
      const [locked] = await tx
        .select({ startDate: clients.startDate })
        .from(clients)
        .where(eq(clients.id, clientId))
        .for("update");
      if (!locked) throw new ClientGone();
      if (puts.size > 0) {
        await tx
          .insert(photos)
          .values(
            [...puts.values()].map((p) => ({
              sha256: p.sha256,
              ext: p.ext,
              width: p.width,
              height: p.height,
              fileSha256: p.fileSha256,
              fileBytes: p.fileBytes,
              viewSha256: p.viewSha256,
              viewWidth: p.viewWidth,
              viewHeight: p.viewHeight,
              method: p.method,
            })),
          )
          .onConflictDoUpdate({
            target: photos.sha256,
            set: {
              ext: sql`excluded.ext`,
              width: sql`excluded.width`,
              height: sql`excluded.height`,
              fileSha256: sql`excluded.file_sha256`,
              fileBytes: sql`excluded.file_bytes`,
              viewSha256: sql`excluded.view_sha256`,
              viewWidth: sql`excluded.view_width`,
              viewHeight: sql`excluded.view_height`,
              method: sql`excluded.method`,
            },
          });
      }

      const existing = await tx.select().from(checkinMessages).where(eq(checkinMessages.clientId, clientId));
      const byFp = new Map(existing.map((r) => [r.fingerprint, r]));
      const maxPos = new Map<string, number>();
      for (const r of existing) {
        if (r.checkinId) maxPos.set(r.checkinId, Math.max(maxPos.get(r.checkinId) ?? 0, r.position ?? 0));
      }
      const clientCheckins = await tx
        .select({ id: checkins.id, key: checkins.key, dueDate: checkins.dueDate, receivedAt: checkins.receivedAt, week: checkins.week })
        .from(checkins)
        .where(eq(checkins.clientId, clientId));
      const checkinByKey = new Map(clientCheckins.flatMap((c) => (c.key ? [[c.key, c.id] as const] : [])));
      const touched = new Set<string>();
      const reopened = new Set<string>(); // existing check-ins that get new messages

      // Messages already stored: new text (re-filled with the version they were filled with) and late photos.
      for (const m of parsed.messages) {
        const r = byFp.get(m.fingerprint);
        if (!r) continue;
        const set: Partial<typeof checkinMessages.$inferInsert> = {};
        // Only a newer export may change the text: an older one would undo the client's edit.
        if ((r.text !== m.text || r.edited !== m.edited) && lastMessageAt > r.textAsOf) {
          set.text = m.text;
          set.edited = m.edited;
          set.textAsOf = lastMessageAt;
          if (r.kind === "questionnaire" && r.questionnaireVersionId) {
            const v = await getVersion(tx, r.questionnaireVersionId);
            if (v) set.fields = fillQuestionnaire(v.fields, m.text);
          }
        } else if (r.kind === "questionnaire" && r.questionnaireVersionId) {
          // Same text: matching may have improved since it was filled. Stored text only, so an older export changes nothing.
          const v = await getVersion(tx, r.questionnaireVersionId);
          // A row stored before the length cap keeps its fields rather than being re-filled as unread.
          const filled = v && r.text.length <= MAX_MESSAGE_CHARS && fillQuestionnaire(v.fields, r.text);
          // Through JSON because that is how `fields` was stored.
          if (filled && !isDeepStrictEqual(JSON.parse(JSON.stringify(filled)), r.fields)) set.fields = filled;
        }
        const sha = photoFor.get(m.fingerprint);
        if (r.photoSha256 === null && sha) {
          set.photoSha256 = sha;
          set.photoProblem = null;
        }
        if (Object.keys(set).length === 0) continue;
        await tx
          .update(checkinMessages)
          .set({ ...set, updatedAt: opts.now })
          .where(eq(checkinMessages.id, r.id));
        counts.messagesUpdated++;
        if (r.checkinId) touched.add(r.checkinId);
      }

      // Week numbers count from the start date, else from the client's first check-in of any kind. A stored one counts
      // from its own week, since the check-in that was week 1 may have been removed.
      const checkinDates = [
        ...clientCheckins.map((c) => weekOneDate(c.dueDate ?? localDate(c.receivedAt, client.timezone), c.week)),
        ...sorted.checkins.map((c) => c.date),
      ].sort();
      const weekBase = locked.startDate ?? checkinDates[0];
      const weekOf = (due: string) => Math.max(1, Math.floor(daysBetween(weekBase, due) / 7) + 1);

      // The same questionnaire can arrive under two fingerprints: as a photo's caption, and as the text of an omitted
      // photo in an export without media.
      const formKey = (at: Date, text: string) => `${at.getTime()}:${text.trim()}`;
      const storedForms = new Set(existing.filter((r) => r.kind === "questionnaire").map((r) => formKey(r.sentAt, r.text)));
      // A caption's copy new to the database takes the photo's text if that is newer: this may be an older export.
      const newerCaption = (m: ExportMessage) => {
        const source = sourceFingerprint(m.fingerprint) === m.fingerprint ? undefined : byFp.get(sourceFingerprint(m.fingerprint));
        return source && source.textAsOf >= lastMessageAt ? source : null;
      };
      const isFresh = (m: ExportMessage) => {
        if (byFp.has(m.fingerprint) || (m.attachment === null && storedForms.has(formKey(m.at, m.text)))) return false;
        // The client has since edited the caption into something that is not a questionnaire.
        const newer = newerCaption(m);
        return newer === null || matchesTemplate(newer.text);
      };

      const newRow = (m: ExportMessage) => {
        const kind = m.attachment?.kind === "photo" ? ("photo" as const) : ("questionnaire" as const);
        const newer = newerCaption(m);
        const text = newer?.text ?? m.text;
        return {
          clientId,
          fingerprint: m.fingerprint,
          kind,
          sentAt: m.at,
          wallTime: m.wallTime,
          timeFlag: m.timeFlag,
          text,
          edited: newer?.edited ?? m.edited,
          textAsOf: newer?.textAsOf ?? lastMessageAt,
          attachmentName: m.attachment?.name ?? null,
          photoSha256: photoFor.get(m.fingerprint) ?? null,
          photoProblem: problems.get(m.fingerprint) ?? null,
          ...(kind === "questionnaire" && template
            ? { questionnaireVersionId: template.versionId, fields: fillQuestionnaire(template.fields, text) }
            : {}),
          createdAt: opts.now,
          updatedAt: opts.now,
        };
      };

      const unplaced: TrayItem[] = []; // new questionnaires whose photos are stored outside any check-in of this day
      for (const sc of sorted.checkins) {
        const msgs = [...sc.photos, ...sc.questionnaires];
        const fresh = msgs.filter(isFresh).sort(bySend);
        if (fresh.length === 0) continue;
        // The check-in made for this key; else where the importer put this check-in's stored messages. A message the
        // coach moved is never followed: it may now sit in another day's check-in.
        let checkinId =
          checkinByKey.get(sc.key) ??
          msgs
            .map((m) => byFp.get(m.fingerprint))
            .find((r) => r?.placedBy === "import" && r.checkinId)?.checkinId ??
          undefined;
        // The photos stay where they are, so a new check-in would hold no photo and count as an arrival.
        if (!checkinId && sc.photos.every((p) => byFp.has(p.fingerprint))) {
          unplaced.push(...fresh.map((message) => ({ message, date: sc.date, reason: "questionnaire_without_photos" as const })));
          continue;
        }
        if (checkinId) {
          reopened.add(checkinId);
        } else {
          const [c] = await tx
            .insert(checkins)
            .values({
              clientId,
              source: "import",
              key: sc.key,
              dueDate: sc.date,
              receivedAt: sc.firstAt,
              firstAt: sc.firstAt,
              lastAt: sc.lastAt,
              week: weekOf(sc.date),
              body: "",
            })
            .returning({ id: checkins.id });
          checkinId = c.id;
          checkinByKey.set(sc.key, c.id);
          counts.checkinsNew++;
        }
        let pos = maxPos.get(checkinId) ?? 0;
        const target = checkinId;
        await tx.insert(checkinMessages).values(fresh.map((m) => ({ ...newRow(m), checkinId: target, position: ++pos, placedBy: "import" })));
        maxPos.set(checkinId, pos);
        touched.add(checkinId);
        counts.messagesNew += fresh.length;
      }

      const trayFresh = [...sorted.tray.filter((t) => isFresh(t.message)), ...unplaced];
      if (unplaced.length > 0) {
        const listed = review.find((i) => i.kind === "tray");
        if (listed) listed.count += unplaced.length;
        else review.push({ kind: "tray", count: unplaced.length });
      }
      if (trayFresh.length > 0) {
        await tx
          .insert(checkinMessages)
          .values(trayFresh.map((t) => ({ ...newRow(t.message), checkinId: null, trayReason: t.reason, trayState: "held", placedBy: "import" })));
        counts.messagesNew += trayFresh.length;
        counts.trayNew = trayFresh.length;
      }

      // New messages in a check-in the coach had reviewed: it needs another look.
      if (reopened.size > 0) await tx.update(checkins).set({ reviewedAt: null }).where(inArray(checkins.id, [...reopened]));
      await refreshCheckins(tx, touched);

      // How far this export covers the chat; the client's mark only moves forward.
      let coveredUntil: Date | null = null;
      if (sorted.coveredUntil) {
        coveredUntil = opts.exportedAt && opts.exportedAt > sorted.coveredUntil ? opts.exportedAt : sorted.coveredUntil;
        if (coveredUntil > opts.now) coveredUntil = opts.now;
        await tx
          .update(clients)
          .set({ exportCoveredUntil: sql`greatest(${clients.exportCoveredUntil}, ${coveredUntil.toISOString()}::timestamptz)` })
          .where(eq(clients.id, clientId));
      }

      const [imp] = await tx
        .insert(checkinImports)
        .values({
          ...row,
          clientId,
          status: "imported",
          finishedAt: new Date(),
          exportLastMessageAt: parsed.lastMessageAt,
          coveredUntil,
          counts,
          review,
        })
        .returning({ id: checkinImports.id });
      await tx.insert(auditLog).values({
        action: "checkin.import",
        entity: "client",
        entityId: clientId,
        meta: {
          importId: imp.id,
          ...counts,
          // What was left out and why, because nothing else keeps it. Attachment names hold only a number and a time.
          smallCopies: smallCopies.map((c) => ({ line: c.small.line, small: c.small.attachment!.name, full: c.full.attachment!.name, difference: Number(c.difference.toFixed(1)) })),
        },
      });
      return imp.id;
    });
  }
}
