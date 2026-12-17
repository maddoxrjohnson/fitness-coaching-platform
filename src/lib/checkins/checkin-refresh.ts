import { and, asc, eq } from "drizzle-orm";
import { checkinMessages, checkins } from "../../db/schema";
import type { Db } from "../../db/types";

/**
 * Recomputes imported check-ins from the messages they now hold: first/last photo time (and received_at from the
 * first) and `body`, the questionnaire texts in send order joined by a blank line, leaving out any the client emptied
 * by an edit. A check-in with no photo
 * messages keeps its first and last times. `received_at` is what the schedule judges, so only a photo the importer
 * placed sets it: one the coach attached from another day never moves it. The exception is a `received_at` no message
 * was sent at, when the message it came from has left and no imported photo remains: it then follows the first photo
 * left, else the first message. Manual check-ins are left alone. Call it after any change to which messages a check-in
 * holds (the importer does, and so do the tray's moves).
 */
export async function refreshCheckins(db: Db, checkinIds: Iterable<string>): Promise<void> {
  for (const id of new Set(checkinIds)) {
    const msgs = await db
      .select({ kind: checkinMessages.kind, sentAt: checkinMessages.sentAt, text: checkinMessages.text, placedBy: checkinMessages.placedBy })
      .from(checkinMessages)
      .where(eq(checkinMessages.checkinId, id))
      .orderBy(asc(checkinMessages.sentAt), asc(checkinMessages.position));
    const photoMsgs = msgs.filter((m) => m.kind === "photo");
    const photoTimes = photoMsgs.map((m) => m.sentAt);
    const [row] = await db.select({ receivedAt: checkins.receivedAt }).from(checkins).where(eq(checkins.id, id));
    const stale = row && !msgs.some((m) => m.sentAt.getTime() === row.receivedAt.getTime());
    const judged = photoMsgs.find((m) => m.placedBy === "import")?.sentAt ?? (stale ? (photoMsgs[0]?.sentAt ?? msgs[0]?.sentAt) : undefined);
    const body = msgs
      .filter((m) => m.kind === "questionnaire" && m.text.trim() !== "")
      .map((m) => m.text)
      .join("\n\n");
    const times = photoTimes.length > 0 ? { firstAt: photoTimes[0], lastAt: photoTimes[photoTimes.length - 1] } : {};
    await db
      .update(checkins)
      .set({ body, ...(judged ? { receivedAt: judged } : {}), ...times })
      .where(and(eq(checkins.id, id), eq(checkins.source, "import")));
  }
}
