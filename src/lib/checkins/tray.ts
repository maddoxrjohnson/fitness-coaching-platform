/**
 * The holding tray: messages the importer would not place in a check-in, and any the coach took out of one. The coach
 * attaches them to a check-in, starts a new check-in from them, or dismisses them; both can be undone. Audit rows hold
 * ids and counts, never message text.
 *
 * Every move locks the client row first, then the check-in, then messages: the importer's order, so a move and an
 * import running in another process wait for each other instead of deadlocking or overwriting a check-in's body.
 */
import { randomUUID } from "node:crypto";
import { and, asc, count, eq, inArray, isNull, max } from "drizzle-orm";
import { auditLog, checkinMessages, checkins, clients, photos } from "../../db/schema";
import type { Db } from "../../db/types";
import { refreshCheckins } from "./checkin-refresh";
import { isUuid, SEND_ORDER } from "./checkin-view";
import { listExceptions } from "./exceptions";
import { poseSlots } from "./pose";
import { isDueDate, localDate, weekOneDate } from "./schedule";
import { getSchedule } from "./schedule-store";

/** Marks a check-in the coach made from the tray. The importer's keys are hex fingerprints, so these never match one. */
const COACH_KEY = "coach-";
const MAX_MESSAGES = 200;
const MOVED = "Some of those messages have already moved. Reload the page and try again.";
const NONE_PICKED = "Tick at least one item.";
const COULD_NOT_SAVE = "Could not save that. Try again.";

export type TrayItem = {
  id: string;
  kind: "photo" | "questionnaire";
  sentAt: Date;
  timeFlag: string | null;
  text: string;
  sha256: string | null;
  viewWidth: number | null;
  viewHeight: number | null;
  problem: string | null;
  /**
   * The stored tray reason (off_day, questionnaire_without_photos, or null when sent back from a check-in), except
   * that `listTray` shows an off_day message whose day has since become a check-in day as now_due. Never stored.
   */
  reason: string | null;
};

export type Tray = { held: TrayItem[]; dismissed: TrayItem[] };

type MoveResult = { ok: true } | { ok: false; message: string };

/** Driver errors can quote the query parameters, which hold message text, so none of it goes on to the logs. */
async function quietly<T extends { ok: boolean }>(move: () => Promise<T>): Promise<T | { ok: false; message: string }> {
  try {
    return await move();
  } catch {
    return { ok: false, message: COULD_NOT_SAVE };
  }
}

const lockClient = async (tx: Db, clientId: string) =>
  (await tx.select({ id: clients.id }).from(clients).where(eq(clients.id, clientId)).for("update")).length > 0;

export async function listTray(db: Db, clientId: string): Promise<Tray> {
  const rows = await db
    .select({
      id: checkinMessages.id,
      kind: checkinMessages.kind,
      sentAt: checkinMessages.sentAt,
      timeFlag: checkinMessages.timeFlag,
      text: checkinMessages.text,
      sha256: checkinMessages.photoSha256,
      viewWidth: photos.viewWidth,
      viewHeight: photos.viewHeight,
      problem: checkinMessages.photoProblem,
      reason: checkinMessages.trayReason,
      state: checkinMessages.trayState,
    })
    .from(checkinMessages)
    .leftJoin(photos, eq(photos.sha256, checkinMessages.photoSha256))
    .where(and(eq(checkinMessages.clientId, clientId), isNull(checkinMessages.checkinId), inArray(checkinMessages.trayState, ["held", "dismissed"])))
    .orderBy(asc(checkinMessages.sentAt), asc(checkinMessages.id));
  const nowDue = await nowDueCheck(db, clientId, rows.some((r) => r.reason === "off_day"));
  const reasonOf = (r: (typeof rows)[number]) => (r.reason === "off_day" && nowDue(r.sentAt) ? "now_due" : r.reason);
  const items = (state: string) => rows.filter((r) => r.state === state).map((r): TrayItem => ({ id: r.id, kind: r.kind as TrayItem["kind"], sentAt: r.sentAt, timeFlag: r.timeFlag, text: r.text, sha256: r.sha256, viewWidth: r.viewWidth, viewHeight: r.viewHeight, problem: r.problem, reason: reasonOf(r) }));
  return { held: items("held"), dismissed: items("dismissed") };
}

/**
 * Whether a message's day is a check-in day now, under today's schedule and every move. An off_day message stays
 * stored as such when the coach moves a day onto it or changes the schedule, so the tray must not call it off-day.
 */
async function nowDueCheck(db: Db, clientId: string, needed: boolean): Promise<(sentAt: Date) => boolean> {
  if (!needed) return () => false;
  const [client] = await db.select({ timezone: clients.timezone }).from(clients).where(eq(clients.id, clientId));
  if (!client) return () => false;
  const schedule = { timezone: client.timezone, rules: await getSchedule(db, clientId) };
  const exceptions = (await listExceptions(db, clientId, "0001-01-01")).map((e) => ({ originalDate: e.originalDate, newDate: e.newDate, deadlineHour: e.deadlineHour ?? undefined }));
  return (sentAt) => isDueDate(schedule, localDate(sentAt, client.timezone), exceptions);
}

/** How many held messages each client has. */
export async function heldCounts(db: Db, clientIds: readonly string[]): Promise<Map<string, number>> {
  if (clientIds.length === 0) return new Map();
  const rows = await db
    .select({ clientId: checkinMessages.clientId, n: count() })
    .from(checkinMessages)
    .where(and(inArray(checkinMessages.clientId, [...clientIds]), isNull(checkinMessages.checkinId), eq(checkinMessages.trayState, "held")))
    .groupBy(checkinMessages.clientId);
  return new Map(rows.map((r) => [r.clientId, r.n]));
}

const validIds = (ids: readonly string[]) => {
  const unique = [...new Set(ids)];
  return unique.every(isUuid) && unique.length <= MAX_MESSAGES ? unique : null;
};

const held = (clientId: string, ids: string[]) =>
  and(inArray(checkinMessages.id, ids), eq(checkinMessages.clientId, clientId), isNull(checkinMessages.checkinId), eq(checkinMessages.trayState, "held"));

export type AttachInput = { clientId: string; messageIds: readonly string[]; /** A check-in id, or "new" to start one from these messages. */ target: string };

/**
 * Moves held messages into a check-in. `placed_by = coach` keeps the importer from following them, and the check-in
 * row is locked as in `relabelPose`. All or nothing: if any message has already moved, none do.
 */
export async function attachHeld(db: Db, input: AttachInput): Promise<MoveResult> {
  const { clientId, target } = input;
  const ids = validIds(input.messageIds);
  if (!ids || !isUuid(clientId)) return { ok: false, message: MOVED };
  if (ids.length === 0) return { ok: false, message: NONE_PICKED };
  if (target !== "new" && !isUuid(target)) return { ok: false, message: "Pick a check-in to attach to." };
  return quietly(() => db.transaction(async (tx): Promise<MoveResult> => {
    if (!(await lockClient(tx, clientId))) return { ok: false, message: MOVED };
    if (target !== "new") {
      const [c] = await tx
        .select({ id: checkins.id })
        .from(checkins)
        .where(and(eq(checkins.id, target), eq(checkins.clientId, clientId)))
        .for("update");
      if (!c) return { ok: false, message: "That check-in is not this client's." };
      await keepPoses(tx, target);
    }
    const rows = await tx.select({ id: checkinMessages.id, sentAt: checkinMessages.sentAt }).from(checkinMessages).where(held(clientId, ids)).orderBy(asc(checkinMessages.sentAt), asc(checkinMessages.id)).for("update");
    if (rows.length !== ids.length) return { ok: false, message: MOVED };

    const checkinId = target === "new" ? (await newCheckin(tx, clientId, rows[0].sentAt))?.id : target;
    if (!checkinId) return { ok: false, message: MOVED };
    await moveInto(tx, checkinId, rows);
    await tx.insert(auditLog).values({ action: "checkin.tray_attach", entity: "client", entityId: clientId, meta: { checkinId, count: rows.length, created: target === "new" } });
    return { ok: true };
  }));
}

/** Appends held rows, oldest first, to a check-in locked by the caller, and refreshes it. */
async function moveInto(tx: Db, checkinId: string, rows: readonly { id: string }[], placedBy: "coach" | "import" = "coach"): Promise<void> {
  const [{ top }] = await tx.select({ top: max(checkinMessages.position) }).from(checkinMessages).where(eq(checkinMessages.checkinId, checkinId));
  let position = top ?? 0;
  const now = new Date();
  for (const r of rows) {
    await tx
      .update(checkinMessages)
      .set({ checkinId, trayState: "attached", placedBy, position: ++position, updatedAt: now })
      .where(eq(checkinMessages.id, r.id));
  }
  await keepPoses(tx, checkinId);
  await refreshCheckins(tx, [checkinId]);
}

/**
 * What `placeMovedDay` did: `placed` messages went into a new check-in numbered `week`; `left` stayed held, because
 * the original or new day already has a check-in or the new day has no held photo.
 */
export type MovedDayResult = { placed: number; week: number | null; left: number };

/**
 * After the coach moves a check-in day from `originalDate` onto `newDate`: the messages the importer held only because
 * `newDate` was not a check-in day then (reason off_day, placed by the import, still held) go into a new check-in for
 * that day. They are placed as the importer's own (placed by the import, the check-in keyed by its first photo, its
 * time that photo's), so a later export's photos and questionnaire from that day join this check-in rather than start
 * another. Unlike the importer, the day's photos make one check-in whatever the gaps between them.
 *
 * Only when one of them is a photo (a day with no photos is no arrival) and neither day has a check-in yet; otherwise
 * they stay held for the coach, and a questionnaire left without photos is relabelled as such, since its day is now a
 * check-in day. Anything else left held keeps off_day in the database, and `listTray` shows it as now_due ("Sent
 * before this day became a check-in day"). Messages the coach took out of a check-in or dismissed are left alone, and removing the move later
 * takes nothing back out (the coach can return them to the tray).
 */
export async function placeMovedDay(db: Db, clientId: string, move: { originalDate: string; newDate: string }): Promise<MovedDayResult> {
  const nothing: MovedDayResult = { placed: 0, week: null, left: 0 };
  if (!isUuid(clientId)) return nothing;
  return db.transaction(async (tx): Promise<MovedDayResult> => {
    if (!(await lockClient(tx, clientId))) return nothing;
    const [client] = await tx.select({ timezone: clients.timezone }).from(clients).where(eq(clients.id, clientId));
    const offDay = await tx
      .select({ id: checkinMessages.id, kind: checkinMessages.kind, sentAt: checkinMessages.sentAt, fingerprint: checkinMessages.fingerprint })
      .from(checkinMessages)
      .where(
        and(
          eq(checkinMessages.clientId, clientId),
          isNull(checkinMessages.checkinId),
          eq(checkinMessages.trayState, "held"),
          eq(checkinMessages.placedBy, "import"),
          eq(checkinMessages.trayReason, "off_day"),
        ),
      )
      .orderBy(asc(checkinMessages.sentAt), asc(checkinMessages.id))
      .for("update");
    const rows = offDay.filter((r) => localDate(r.sentAt, client.timezone) === move.newDate);
    if (rows.length === 0) return nothing;
    const firstPhoto = rows.find((r) => r.kind === "photo");
    if (!firstPhoto) {
      // Questionnaires only: held as off_day, but their day is now a check-in day.
      await tx.update(checkinMessages).set({ trayReason: "questionnaire_without_photos", updatedAt: new Date() }).where(inArray(checkinMessages.id, rows.map((r) => r.id)));
      return { ...nothing, left: rows.length };
    }
    const existing = await tx.select({ dueDate: checkins.dueDate, at: checkins.receivedAt }).from(checkins).where(eq(checkins.clientId, clientId));
    const days = new Set(existing.map((c) => c.dueDate ?? localDate(c.at, client.timezone)));
    if (days.has(move.newDate) || days.has(move.originalDate)) return { ...nothing, left: rows.length };
    const made = await newCheckin(tx, clientId, firstPhoto.sentAt, firstPhoto.fingerprint);
    if (!made) return nothing;
    await moveInto(tx, made.id, rows, "import");
    await tx.insert(auditLog).values({ action: "checkin.tray_attach", entity: "client", entityId: clientId, meta: { checkinId: made.id, count: rows.length, created: true, movedDay: true } });
    return { placed: rows.length, week: made.week, left: 0 };
  });
}

/**
 * Writes down the check-in's current pose numbers. Unset numbers follow send order, so without this an attached photo
 * sent earlier would take pose 1 and shift the rest, and week-to-week comparison would pair the wrong photos.
 */
async function keepPoses(tx: Db, checkinId: string): Promise<void> {
  const rows = await tx
    .select({ id: checkinMessages.id, pose: checkinMessages.pose })
    .from(checkinMessages)
    .where(and(eq(checkinMessages.checkinId, checkinId), eq(checkinMessages.kind, "photo")))
    .orderBy(...SEND_ORDER);
  const stored = new Map(rows.map((r) => [r.id, r.pose]));
  for (const s of poseSlots(rows)) {
    if (stored.get(s.id) !== s.pose) await tx.update(checkinMessages).set({ pose: s.pose }).where(eq(checkinMessages.id, s.id));
  }
}

/**
 * A check-in for the day of `at` in the client's zone, numbered the way the importer numbers weeks. Keyed by `key`
 * when given (the importer's key, its first photo's fingerprint), else as the coach's own.
 */
async function newCheckin(tx: Db, clientId: string, at: Date, key?: string): Promise<{ id: string; week: number } | null> {
  const [client] = await tx.select({ timezone: clients.timezone, startDate: clients.startDate }).from(clients).where(eq(clients.id, clientId));
  if (!client) return null;
  const date = localDate(at, client.timezone);
  // From stored weeks, as the importer does: the check-in that was week 1 may have been removed.
  const stored = await tx.select({ at: checkins.receivedAt, dueDate: checkins.dueDate, week: checkins.week }).from(checkins).where(eq(checkins.clientId, clientId));
  const earliest = [date, ...stored.map((c) => weekOneDate(c.dueDate ?? localDate(c.at, client.timezone), c.week))].sort()[0];
  const base = client.startDate ?? earliest;
  const days = Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${base}T00:00:00Z`)) / 86_400_000);
  const [c] = await tx
    .insert(checkins)
    .values({ clientId, source: "import", key: key ?? `${COACH_KEY}${randomUUID()}`, dueDate: date, receivedAt: at, firstAt: at, lastAt: at, week: Math.max(1, Math.floor(days / 7) + 1), body: "" })
    .returning({ id: checkins.id, week: checkins.week });
  return c;
}

export async function dismissHeld(db: Db, input: { clientId: string; messageIds: readonly string[] }): Promise<MoveResult> {
  const { clientId } = input;
  const ids = validIds(input.messageIds);
  if (!ids || !isUuid(clientId)) return { ok: false, message: MOVED };
  if (ids.length === 0) return { ok: false, message: NONE_PICKED };
  return quietly(() => db.transaction(async (tx): Promise<MoveResult> => {
    if (!(await lockClient(tx, clientId))) return { ok: false, message: MOVED };
    const rows = await tx.select({ id: checkinMessages.id }).from(checkinMessages).where(held(clientId, ids)).for("update");
    if (rows.length !== ids.length) return { ok: false, message: MOVED };
    await tx.update(checkinMessages).set({ trayState: "dismissed", updatedAt: new Date() }).where(held(clientId, ids));
    await tx.insert(auditLog).values({ action: "checkin.tray_dismiss", entity: "client", entityId: clientId, meta: { count: rows.length } });
    return { ok: true };
  }));
}

const backToHeld = () => ({ checkinId: null, trayState: "held", placedBy: "coach", pose: null, position: null, updatedAt: new Date() });

/** Holds the questionnaires of a check-in being removed, with the reason `sortExport` would give each one. */
async function holdQuestionnaires(tx: Db, clientId: string, rows: readonly { id: string; sentAt: Date }[]): Promise<void> {
  if (rows.length === 0) return;
  const [client] = await tx.select({ timezone: clients.timezone }).from(clients).where(eq(clients.id, clientId));
  const schedule = { timezone: client.timezone, rules: await getSchedule(tx, clientId) };
  const exceptions = (await listExceptions(tx, clientId, "0001-01-01")).map((e) => ({ originalDate: e.originalDate, newDate: e.newDate, deadlineHour: e.deadlineHour ?? undefined }));
  for (const r of rows) {
    const due = isDueDate(schedule, localDate(r.sentAt, client.timezone), exceptions);
    await tx.update(checkinMessages).set({ ...backToHeld(), trayReason: due ? "questionnaire_without_photos" : "off_day" }).where(eq(checkinMessages.id, r.id));
  }
}

/**
 * Takes a message out of its check-in, wherever it came from, or undoes a dismiss. `placed_by = coach` stops the
 * importer following the message back, and its fingerprint stays stored, so a later export recreates nothing.
 *
 * An imported check-in (the coach's own are too) left with no messages or no photos is removed, since a day with no
 * photos must not count as an arrival; any questionnaires left go to the tray with it. A manual one stays, with its
 * typed body. This holds whatever the page asked first: the prompt there is only a prompt. `deletedCheckin` tells the
 * caller the page it is on has gone.
 */
export async function returnToTray(db: Db, input: { clientId: string; messageId: string }): Promise<(MoveResult & { deletedCheckin?: boolean })> {
  const { clientId, messageId } = input;
  const gone = { ok: false as const, message: "That message has already moved. Reload the page." };
  if (!isUuid(clientId) || !isUuid(messageId)) return gone;
  const mine = and(eq(checkinMessages.id, messageId), eq(checkinMessages.clientId, clientId));

  return quietly(() => db.transaction(async (tx): Promise<MoveResult & { deletedCheckin?: boolean }> => {
    if (!(await lockClient(tx, clientId))) return gone;
    const [m] = await tx.select({ checkinId: checkinMessages.checkinId, state: checkinMessages.trayState, kind: checkinMessages.kind }).from(checkinMessages).where(mine);
    if (!m) return gone;
    let deletedCheckin = false;
    let removed = {};
    if (m.state === "dismissed" && m.checkinId === null) {
      await tx.update(checkinMessages).set({ checkinId: null, trayState: "held", pose: null, position: null, updatedAt: new Date() }).where(mine);
    } else if ((m.state === "attached" || m.state === null) && m.checkinId) {
      const [c] = await tx.select({ source: checkins.source, week: checkins.week, dueDate: checkins.dueDate, reviewedAt: checkins.reviewedAt }).from(checkins).where(eq(checkins.id, m.checkinId)).for("update");
      if (!c) return gone;
      await tx.update(checkinMessages).set(backToHeld()).where(mine);
      const left = await tx.select({ id: checkinMessages.id, kind: checkinMessages.kind, sentAt: checkinMessages.sentAt }).from(checkinMessages).where(eq(checkinMessages.checkinId, m.checkinId));
      const lastPhotoLeft = m.kind === "photo" && left.every((r) => r.kind !== "photo");
      if (c.source === "import" && (left.length === 0 || lastPhotoLeft)) {
        await holdQuestionnaires(tx, clientId, left);
        await tx.delete(checkins).where(eq(checkins.id, m.checkinId));
        deletedCheckin = true;
        removed = { week: c.week, dueDate: c.dueDate, reviewed: c.reviewedAt !== null, questionnaires: left.length };
      } else {
        await refreshCheckins(tx, [m.checkinId]);
      }
    } else {
      return gone;
    }
    await tx.insert(auditLog).values({ action: "checkin.tray_return", entity: "checkin_message", entityId: messageId, meta: { from: m.state ?? "import", checkinId: m.checkinId, deletedCheckin, ...removed } });
    return { ok: true, deletedCheckin };
  }));
}
