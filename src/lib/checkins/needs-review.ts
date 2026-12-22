/**
 * What needs the coach's eye on a client, worked out when asked so an item clears when its cause does. Check-in items
 * (flagged answers, photos not stored, uncertain times) count only until the check-in is reviewed; held messages until
 * the tray is emptied. Items from the newest export stand until the coach dismisses them, by a key that survives the
 * next export repeating the whole chat. Mechanical only: nothing here reads what a client wrote.
 */
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { auditLog, checkinImports, checkinMessages, checkins, clients } from "../../db/schema";
import type { Db } from "../../db/types";
import { isUuid } from "../../db/uuid";
import { errorFields } from "../log/error-fields";
import { plural } from "../plural";
import type { CoachField } from "./checkin-view";
import { sourceFingerprint } from "./export-sort";
import type { ImportReviewItem } from "./import-types";
import type { FillResult } from "./questionnaire";
import { heldCounts } from "./tray";

export type CheckinIssue = { checkinId: string; week: number; flaggedAnswers: number; photosNotStored: number; uncertainTimes: number };
export type ExportIssue = { key: string; text: string };
export type ClientReview = { held: number; checkins: CheckinIssue[]; exports: ExportIssue[]; total: number };

export const NO_REVIEW: ClientReview = { held: 0, checkins: [], exports: [], total: 0 };

/**
 * The item's key and wording, or null for kinds shown from live data instead: the tray, photo problems and times.
 * Counts are in the key so that more of the same comes back; line numbers are not, as they change with each export.
 */
function exportIssue(item: ImportReviewItem): ExportIssue | null {
  switch (item.kind) {
    case "unknown_sender":
      return { key: `unknown_sender:${item.name}`, text: `Someone else is in this chat: ${item.name}. Their messages were not imported as the client's.` };
    case "no_schedule":
      return { key: "no_schedule", text: "This client had no check-in schedule at the last import, so days could not be judged." };
    case "no_template":
      return { key: "no_template", text: "This client had no questionnaire template at the last import, so no questionnaires were filled in." };
    case "media_omitted":
      return { key: `media_omitted:${item.count}`, text: `The last export left out ${plural(item.count, "media file")}, so missed days cannot be judged from it. Export again with Include media.` };
    case "long_messages":
      return { key: `long_messages:${item.count}`, text: `${plural(item.count, "message")} from the client in the last export ${item.count === 1 ? "was" : "were"} too long to read as a check-in (over 20,000 characters). Read ${item.count === 1 ? "it" : "them"} in WhatsApp.` };
    case "doubtful_lines":
      return { key: `doubtful_lines:${item.lines.length}`, text: `${plural(item.lines.length, "line")} in the last export looked like a new message but had an impossible date, and stayed part of the message before.` };
    case "stored_photo_damaged":
      return { key: `stored_photo_damaged:${item.sha256}`, text: "A stored photo is damaged on disk and the last export did not include it. Export the chat with media to restore it." };
    default:
      return null;
  }
}

function flaggedAnswers(fill: FillResult | null, coach: Record<string, CoachField>): number {
  return (fill?.fields ?? []).filter((f) => f.flag !== null && !coach[f.key]).length;
}

/** One entry per client asked about; clients with nothing to check get an empty one. */
export async function clientReviews(db: Db, clientIds: readonly string[]): Promise<Map<string, ClientReview>> {
  const out = new Map<string, ClientReview>();
  if (clientIds.length === 0) return out;
  const ids = [...clientIds];
  const held = await heldCounts(db, ids);

  const rows = await db
    .select({
      clientId: checkins.clientId,
      checkinId: checkins.id,
      week: checkins.week,
      fingerprint: checkinMessages.fingerprint,
      fields: checkinMessages.fields,
      coachFields: checkinMessages.coachFields,
      photoProblem: checkinMessages.photoProblem,
      timeFlag: checkinMessages.timeFlag,
    })
    .from(checkinMessages)
    .innerJoin(checkins, eq(checkinMessages.checkinId, checkins.id))
    .where(and(inArray(checkins.clientId, ids), isNull(checkins.reviewedAt)));

  const latest = await db
    .selectDistinctOn([checkinImports.clientId], { clientId: checkinImports.clientId, review: checkinImports.review })
    .from(checkinImports)
    .where(and(inArray(checkinImports.clientId, ids), eq(checkinImports.status, "imported")))
    .orderBy(checkinImports.clientId, desc(checkinImports.finishedAt));
  const acks = await db.select({ id: clients.id, acks: clients.reviewAcks }).from(clients).where(inArray(clients.id, ids));

  for (const id of ids) {
    const byCheckin = new Map<string, CheckinIssue>();
    const timed = new Set<string>(); // a photo and the questionnaire in its caption are one uncertain time
    for (const r of rows) {
      if (r.clientId !== id) continue;
      const flagged = flaggedAnswers(r.fields as FillResult | null, r.coachFields as Record<string, CoachField>);
      if (flagged === 0 && !r.photoProblem && !r.timeFlag) continue;
      const entry = byCheckin.get(r.checkinId) ?? { checkinId: r.checkinId, week: r.week, flaggedAnswers: 0, photosNotStored: 0, uncertainTimes: 0 };
      entry.flaggedAnswers += flagged;
      if (r.photoProblem) entry.photosNotStored++;
      const sent = `${r.checkinId}:${sourceFingerprint(r.fingerprint)}`;
      if (r.timeFlag && !timed.has(sent)) {
        timed.add(sent);
        entry.uncertainTimes++;
      }
      byCheckin.set(r.checkinId, entry);
    }
    const acked = new Set(acks.find((a) => a.id === id)?.acks ?? []);
    const items = (latest.find((l) => l.clientId === id)?.review ?? []) as ImportReviewItem[];
    const exports = items.flatMap((i) => exportIssue(i) ?? []).filter((i) => !acked.has(i.key));
    const issues = [...byCheckin.values()].sort((a, b) => b.week - a.week);
    const heldCount = held.get(id) ?? 0;
    out.set(id, { held: heldCount, checkins: issues, exports, total: (heldCount > 0 ? 1 : 0) + issues.length + exports.length });
  }
  return out;
}

/**
 * Stops one export item showing. Only an item showing now can be dismissed, so a form cannot fill the list with junk.
 * The key can hold a sender's name and driver errors quote parameters, so only the error's name and code are logged.
 */
export async function dismissReviewItem(db: Db, clientId: string, key: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const gone = { ok: false as const, message: "That item has already gone. Reload the page." };
  if (!isUuid(clientId)) return gone;
  try {
    const review = (await clientReviews(db, [clientId])).get(clientId);
    if (!review?.exports.some((i) => i.key === key)) return gone;
    await db.transaction(async (tx) => {
      await tx
        .update(clients)
        .set({ reviewAcks: sql`(${clients.reviewAcks} - ${key}::text) || jsonb_build_array(${key}::text)` })
        .where(eq(clients.id, clientId));
      // Only the kind: the rest of the key can be a sender's name.
      await tx.insert(auditLog).values({ action: "checkin.review_dismiss", entity: "client", entityId: clientId, meta: { kind: key.split(":")[0] } });
    });
    return { ok: true };
  } catch (e) {
    console.error("review item not dismissed", errorFields(e));
    return { ok: false, message: "Could not save that. Try again." };
  }
}
