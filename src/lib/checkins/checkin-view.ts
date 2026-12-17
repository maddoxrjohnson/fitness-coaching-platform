import { and, asc, eq, inArray } from "drizzle-orm";
import { checkinMessages, checkins, clients, photos } from "../../db/schema";
import type { Db } from "../../db/types";
import { reviewedWeek, type WeekSummary } from "../sheets/tracker";
import { checkinLocalDate, loadTracker } from "../sheets/tracker-store";
import { poseSlots } from "./pose";
import type { FieldFlag, FieldType, FillResult } from "./questionnaire";
import { getVersion, type TemplateVersion } from "./questionnaire-store";
import { getSchedule } from "./schedule-store";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (s: string) => UUID.test(s);

/** The order a check-in's messages were sent in. */
export const SEND_ORDER = [asc(checkinMessages.sentAt), asc(checkinMessages.position), asc(checkinMessages.id)];

/** A photo message in its check-in. `sha256` is null when the photo was not stored; `problem` then says why. */
export type PhotoSlot = {
  id: string;
  pose: number;
  sentAt: Date;
  timeFlag: string | null;
  sha256: string | null;
  viewWidth: number | null;
  viewHeight: number | null;
  problem: string | null;
};

/** The coach's typed answer, stored in `checkin_messages.coach_fields` under the field's key. */
export type CoachField = { raw: string; value: string | number; unit: string | null };

export type FieldView = {
  key: string;
  question: string;
  type: FieldType;
  /** The imported answer as the client wrote it; null when the question line was not found. */
  raw: string | null;
  flag: FieldFlag | null;
  /** The coach's typed answer; when set it wins over the imported one. */
  coach: CoachField | null;
};

export type MessageView = {
  id: string;
  sentAt: Date;
  text: string;
  edited: boolean;
  timeFlag: string | null;
  /** Template order. Empty when the message has no template version or no filled fields: show only the original. */
  fields: FieldView[];
};

export type CheckinLink = { id: string; week: number; receivedAt: Date; reviewed: boolean };

export type CheckinView = {
  client: { id: string; name: string; timezone: string };
  checkin: { id: string; week: number; receivedAt: Date; body: string; reviewed: boolean; source: string };
  previous: CheckinLink | null;
  next: CheckinLink | null;
  /** Every check-in of this client, oldest first. */
  all: CheckinLink[];
  photos: PhotoSlot[];
  questionnaires: MessageView[];
  /** The earlier check-in shown beside this one; null when there is none. */
  compare: { checkin: CheckinLink; photos: PhotoSlot[] } | null;
  /** The tracker week this check-in reviews; null when there is none. */
  reviewed: WeekSummary | null;
};

/** The photos of each check-in with their effective pose numbers, in send order. One query for all of them. */
export async function loadPhotoSlots(db: Db, checkinIds: readonly string[]): Promise<Map<string, PhotoSlot[]>> {
  const out = new Map<string, PhotoSlot[]>();
  if (checkinIds.length === 0) return out;
  const rows = await db
    .select({
      id: checkinMessages.id,
      checkinId: checkinMessages.checkinId,
      pose: checkinMessages.pose,
      sentAt: checkinMessages.sentAt,
      timeFlag: checkinMessages.timeFlag,
      sha256: checkinMessages.photoSha256,
      viewWidth: photos.viewWidth,
      viewHeight: photos.viewHeight,
      problem: checkinMessages.photoProblem,
    })
    .from(checkinMessages)
    .leftJoin(photos, eq(photos.sha256, checkinMessages.photoSha256))
    .where(and(inArray(checkinMessages.checkinId, [...checkinIds]), eq(checkinMessages.kind, "photo")))
    .orderBy(...SEND_ORDER);
  for (const id of checkinIds) {
    out.set(id, poseSlots(rows.filter((r) => r.checkinId === id)));
  }
  return out;
}

async function questionnairesOf(db: Db, clientId: string, checkinId: string): Promise<MessageView[]> {
  const rows = await db
    .select()
    .from(checkinMessages)
    .where(and(eq(checkinMessages.checkinId, checkinId), eq(checkinMessages.clientId, clientId), eq(checkinMessages.kind, "questionnaire")))
    .orderBy(...SEND_ORDER);
  const versions = new Map<string, TemplateVersion | null>();
  const out: MessageView[] = [];
  for (const m of rows) {
    const versionId = m.questionnaireVersionId;
    if (versionId && !versions.has(versionId)) versions.set(versionId, await getVersion(db, versionId));
    const version = versionId ? versions.get(versionId) : null;
    const filled = (m.fields as FillResult | null)?.fields ?? [];
    const coach = m.coachFields as Record<string, CoachField>;
    out.push({
      id: m.id,
      sentAt: m.sentAt,
      text: m.text,
      edited: m.edited,
      timeFlag: m.timeFlag,
      fields:
        version && filled.length > 0
          ? version.fields.map((q) => {
              const f = filled.find((x) => x.key === q.key);
              return { key: q.key, question: q.question, type: q.type, raw: f?.raw ?? null, flag: f ? f.flag : "missing", coach: coach[q.key] ?? null };
            })
          : [],
    });
  }
  return out;
}

/**
 * Everything the check-in page shows, or null when the ids are not valid or the check-in is not this client's.
 * `compareId` is used only when it is an earlier check-in of this client; anything else falls back to the previous one.
 */
export async function getCheckinView(db: Db, clientId: string, checkinId: string, compareId: string | null): Promise<CheckinView | null> {
  if (!isUuid(clientId) || !isUuid(checkinId)) return null;
  const [client] = await db
    .select({ id: clients.id, name: clients.displayName, timezone: clients.timezone })
    .from(clients)
    .where(eq(clients.id, clientId));
  if (!client) return null;
  const rows = await db
    .select({ id: checkins.id, week: checkins.week, receivedAt: checkins.receivedAt, reviewedAt: checkins.reviewedAt, body: checkins.body, source: checkins.source, dueDate: checkins.dueDate })
    .from(checkins)
    .where(eq(checkins.clientId, clientId))
    .orderBy(asc(checkins.week), asc(checkins.receivedAt), asc(checkins.id));
  const at = rows.findIndex((r) => r.id === checkinId);
  if (at < 0) return null;
  const all = rows.map((r) => ({ id: r.id, week: r.week, receivedAt: r.receivedAt, reviewed: r.reviewedAt !== null }));
  const earlier = all.slice(0, at);
  const compare = earlier.find((c) => c.id === compareId) ?? earlier.at(-1) ?? null;
  const slots = await loadPhotoSlots(db, compare ? [checkinId, compare.id] : [checkinId]);
  const schedule = { timezone: client.timezone, rules: await getSchedule(db, clientId) };
  const tracker = await loadTracker(db, clientId, schedule);
  return {
    client,
    checkin: { ...all[at], body: rows[at].body, source: rows[at].source },
    previous: earlier.at(-1) ?? null,
    next: all[at + 1] ?? null,
    all,
    photos: slots.get(checkinId) ?? [],
    questionnaires: await questionnairesOf(db, clientId, checkinId),
    compare: compare ? { checkin: compare, photos: slots.get(compare.id) ?? [] } : null,
    reviewed: reviewedWeek(tracker.weeks, checkinLocalDate(rows[at], client.timezone), schedule),
  };
}
