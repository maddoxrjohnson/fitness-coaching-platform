/**
 * The last step of the check-in import (`import.ts`): one transaction that writes every row, with the client's row
 * locked first. Photos are already stored and verified (`import-photos.ts`). If anything here fails, nothing is written.
 */
import { isDeepStrictEqual } from "node:util";
import { eq, inArray, sql } from "drizzle-orm";
import { auditLog, checkinImports, checkinMessages, checkins, clients, photos } from "../../db/schema";
import type { Db } from "../../db/types";
import type { StoredPhoto } from "../photos/store";
import { checkinLocalDate } from "../sheets/tracker-store";
import { refreshCheckins } from "./checkin-refresh";
import type { ExportMessage, ParsedExport } from "./export-parse";
import { type SortResult, sourceFingerprint, type TrayItem } from "./export-sort";
import type { SmallCopy } from "./hd-copies";
import type { StoredPhotos } from "./import-photos";
import { type ImportCounts, type ImportReviewItem, zeroCounts } from "./import-types";
import { MAX_MESSAGE_CHARS, fillQuestionnaire } from "./questionnaire";
import { type TemplateVersion, getVersion } from "./questionnaire-store";
import { weekNumber, weekOneStart } from "./schedule";

/** The client was deleted while the import ran. */
export class ClientGone extends Error {}

type ImportRows = {
  /** What every row of this import in `checkin_imports` says, however it ends. */
  row: { source: string; zipSha256: string; startedAt: Date };
  client: { id: string; timezone: string };
  /** The export as it was sorted: lined up with the stored messages, without small copies, captions split off. */
  parsed: ParsedExport;
  sorted: SortResult;
  template: TemplateVersion | null;
  matchesTemplate: (text: string) => boolean;
  stored: StoredPhotos;
  smallCopies: readonly SmallCopy[];
  review: readonly ImportReviewItem[];
  exportedAt?: Date;
  now: Date;
};

type StoredMessage = typeof checkinMessages.$inferSelect;

/** Postgres takes at most 65,535 values in one statement and a message row is about 20, so long inserts go in parts. */
const INSERT_ROWS = 1_000;

function inParts<T>(rows: readonly T[]): T[][] {
  const parts: T[][] = [];
  for (let i = 0; i < rows.length; i += INSERT_ROWS) parts.push(rows.slice(i, i + INSERT_ROWS));
  return parts;
}

const bySend = (a: ExportMessage, b: ExportMessage) => a.at.getTime() - b.at.getTime() || a.line - b.line;

/** Throws `ClientGone` when the client no longer exists; any other error is the database's. */
export async function writeImportRows(db: Db, input: ImportRows): Promise<{ importId: string; counts: ImportCounts; review: ImportReviewItem[] }> {
  const { row, client, parsed, sorted, template, matchesTemplate, stored, smallCopies, now } = input;
  const clientId = client.id;
  const lastMessageAt = parsed.lastMessageAt!;
  const counts: ImportCounts = {
    ...zeroCounts(),
    photosStored: stored.added,
    smallCopiesSkipped: smallCopies.length,
    photoProblems: stored.problems.size,
  };
  const review = [...input.review];

  const importId = await db.transaction(async (tx) => {
    const [locked] = await tx
      .select({ startDate: clients.startDate })
      .from(clients)
      .where(eq(clients.id, clientId))
      .for("update");
    if (!locked) throw new ClientGone();
    await writePhotos(tx, stored.puts);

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
    const reopened = new Set<string>(); // existing check-ins that get new messages

    const updated = await updateStored(tx, parsed, byFp, stored.photoFor, now);
    counts.messagesUpdated = updated.count;
    const touched = updated.checkinIds;

    const storedWeeks = clientCheckins.map((c) => ({ date: checkinLocalDate(c, client.timezone), week: c.week }));
    const weekOne = weekOneStart(locked.startDate, storedWeeks, sorted.checkins.map((c) => c.date));
    const weekOf = (due: string) => weekNumber(weekOne, due);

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
        photoSha256: stored.photoFor.get(m.fingerprint) ?? null,
        photoProblem: stored.problems.get(m.fingerprint) ?? null,
        ...(kind === "questionnaire" && template
          ? { questionnaireVersionId: template.versionId, fields: fillQuestionnaire(template.fields, text) }
          : {}),
        createdAt: now,
        updatedAt: now,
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
      const rows = fresh.map((m) => ({ ...newRow(m), checkinId: target, position: ++pos, placedBy: "import" }));
      for (const part of inParts(rows)) await tx.insert(checkinMessages).values(part);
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
      const rows = trayFresh.map((t) => ({ ...newRow(t.message), checkinId: null, trayReason: t.reason, trayState: "held", placedBy: "import" }));
      for (const part of inParts(rows)) await tx.insert(checkinMessages).values(part);
      counts.messagesNew += trayFresh.length;
      counts.trayNew = trayFresh.length;
    }

    // New messages in a check-in the coach had reviewed: it needs another look.
    if (reopened.size > 0) await tx.update(checkins).set({ reviewedAt: null }).where(inArray(checkins.id, [...reopened]));
    await refreshCheckins(tx, touched);

    // How far this export covers the chat; the client's mark only moves forward.
    let coveredUntil: Date | null = null;
    if (sorted.coveredUntil) {
      coveredUntil = input.exportedAt && input.exportedAt > sorted.coveredUntil ? input.exportedAt : sorted.coveredUntil;
      if (coveredUntil > now) coveredUntil = now;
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
        exportLastMessageAt: lastMessageAt,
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
  return { importId, counts, review };
}

/** Writes the photos' rows; one that is there already takes the hashes and sizes of the files as stored now. */
async function writePhotos(tx: Db, puts: ReadonlyMap<string, StoredPhoto>): Promise<void> {
  for (const part of inParts([...puts.values()])) {
    await tx
      .insert(photos)
      .values(
        part.map((p) => ({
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
}

/**
 * Messages already stored: new text (re-filled with the version they were filled with) and late photos. Returns how
 * many rows changed and the check-ins they are in.
 */
async function updateStored(
  tx: Db,
  parsed: ParsedExport,
  byFp: ReadonlyMap<string, StoredMessage>,
  photoFor: ReadonlyMap<string, string>,
  now: Date,
): Promise<{ count: number; checkinIds: Set<string> }> {
  const lastMessageAt = parsed.lastMessageAt!;
  const checkinIds = new Set<string>();
  let count = 0;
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
      .set({ ...set, updatedAt: now })
      .where(eq(checkinMessages.id, r.id));
    count++;
    if (r.checkinId) checkinIds.add(r.checkinId);
  }
  return { count, checkinIds };
}
