/**
 * The coach's edits on the check-in page: typed answers and pose numbers. Both live in columns the importer never
 * writes, so a later import leaves them alone. Audit rows hold ids, field keys and pose numbers only, never answers.
 */
import { and, eq, sql } from "drizzle-orm";
import { auditLog, checkinMessages, checkins } from "../../db/schema";
import type { Db } from "../../db/types";
import { isUuid } from "../../db/uuid";
import { errorFields } from "../log/error-fields";
import { type CoachField, SEND_ORDER } from "./checkin-view";
import { movePose, poseChoices, poseSlots } from "./pose";
import { parseAnswer, type QuestionField } from "./questionnaire";
import { getVersion } from "./questionnaire-store";
import { lockClient } from "./tray";

const MAX_ANSWER = 2000;
const NOT_THIS_CLIENT = "That message is not in this client's check-ins.";
const NOT_THIS_CHECKIN = "That photo is not in this check-in.";

type CorrectionInput = { clientId: string; messageId: string; key: string; value: string };
type CorrectionResult = { ok: true; changed: boolean; cleared: boolean } | { ok: false; message: string } | { ok: false; fieldError: string };

function invalidAnswer(f: QuestionField): string {
  if (f.type === "scale") return `Enter a number from ${f.min} to ${f.max}.`;
  const range =
    f.min !== null && f.max !== null ? ` from ${f.min} to ${f.max}` : f.min !== null ? ` of ${f.min} or more` : f.max !== null ? ` of ${f.max} or less` : "";
  return `Enter a number${range}${f.units.length > 0 ? `, with ${f.units[0]} after it if you like` : ""}.`;
}

/** Driver errors can quote the query parameters, which hold the answer, so only the error's name and code are logged. */
function notSaved(e: unknown): CorrectionResult {
  console.error("check-in answer not saved", errorFields(e));
  return { ok: false, message: "Could not save the answer. Try again." };
}

/**
 * Saves the coach's typed answer to one field, or removes it when the input is empty so the imported answer shows
 * again. A single jsonb update, so two quick saves on different fields of one message cannot overwrite each other.
 */
export async function correctField(db: Db, input: CorrectionInput): Promise<CorrectionResult> {
  const { clientId, messageId, key } = input;
  if (!isUuid(clientId) || !isUuid(messageId)) return { ok: false, message: NOT_THIS_CLIENT };
  let message: { versionId: string | null; coachFields: unknown } | undefined;
  let version: Awaited<ReturnType<typeof getVersion>> | null = null;
  try {
    [message] = await db
      .select({ versionId: checkinMessages.questionnaireVersionId, coachFields: checkinMessages.coachFields })
      .from(checkinMessages)
      .where(and(eq(checkinMessages.id, messageId), eq(checkinMessages.clientId, clientId), eq(checkinMessages.kind, "questionnaire")));
    if (message?.versionId) version = await getVersion(db, message.versionId);
  } catch (e) {
    return notSaved(e); // keeps the form, and what was typed in it, on the page
  }
  if (!message) return { ok: false, message: NOT_THIS_CLIENT };
  const field = version?.fields.find((f) => f.key === key);
  if (!field) return { ok: false, message: "That question is not in this message's template." };

  const raw = input.value.trim();
  if (raw.length > MAX_ANSWER) return { ok: false, fieldError: `Keep the answer under ${MAX_ANSWER} characters.` };
  const parsed = parseAnswer(field, raw);
  if (parsed.flag === "invalid") return { ok: false, fieldError: invalidAnswer(field) };
  const held = (message.coachFields as Record<string, CoachField>)[key];
  const cleared = parsed.value === null;
  if (cleared ? !held : held?.raw === raw) return { ok: true, changed: false, cleared };

  const entry: CoachField | null = parsed.value === null ? null : { raw, value: parsed.value, unit: parsed.unit };
  const merged = entry
    ? sql`${checkinMessages.coachFields} || jsonb_build_object(${key}::text, ${JSON.stringify(entry)}::text::jsonb)`
    : sql`${checkinMessages.coachFields} - ${key}::text`;
  try {
    await db.transaction(async (tx) => {
      await tx
        .update(checkinMessages)
        .set({ coachFields: merged, updatedAt: new Date() })
        .where(and(eq(checkinMessages.id, messageId), eq(checkinMessages.clientId, clientId)));
      await tx.insert(auditLog).values({ action: "checkin.correct", entity: "checkin_message", entityId: messageId, meta: { key, cleared } });
    });
  } catch (e) {
    return notSaved(e);
  }
  return { ok: true, changed: true, cleared };
}

type RelabelInput = { clientId: string; checkinId: string; messageId: string; pose: number };

/**
 * Gives a photo a pose number; a photo already holding it takes the old number. Every photo of the check-in gets its
 * number written, with the check-in row locked, so two relabels run one after the other and never leave duplicates.
 * The client row is locked first, as in `tray.ts`: an import updates messages before their check-in, so without it the
 * two could each hold what the other waits for.
 */
export async function relabelPose(db: Db, input: RelabelInput): Promise<{ ok: true; changed: boolean } | { ok: false; message: string }> {
  const { clientId, checkinId, messageId, pose } = input;
  if (!isUuid(clientId) || !isUuid(checkinId) || !isUuid(messageId)) return { ok: false, message: NOT_THIS_CHECKIN };
  return db.transaction(async (tx) => {
    if (!(await lockClient(tx, clientId))) return { ok: false, message: NOT_THIS_CHECKIN };
    const [checkin] = await tx
      .select({ id: checkins.id })
      .from(checkins)
      .where(and(eq(checkins.id, checkinId), eq(checkins.clientId, clientId)))
      .for("update");
    if (!checkin) return { ok: false, message: NOT_THIS_CHECKIN };
    const rows = await tx
      .select({ id: checkinMessages.id, pose: checkinMessages.pose })
      .from(checkinMessages)
      .where(and(eq(checkinMessages.checkinId, checkinId), eq(checkinMessages.clientId, clientId), eq(checkinMessages.kind, "photo")))
      .orderBy(...SEND_ORDER);
    const slots = poseSlots(rows);
    const photo = slots.find((s) => s.id === messageId);
    if (!photo) return { ok: false, message: NOT_THIS_CHECKIN };
    if (!poseChoices(slots).includes(pose)) return { ok: false, message: "Pick a pose number from the list." };
    if (photo.pose === pose) return { ok: true, changed: false };

    const now = new Date();
    const stored = new Map(rows.map((r) => [r.id, r.pose]));
    for (const s of movePose(slots, messageId, pose)) {
      if (stored.get(s.id) === s.pose) continue;
      await tx.update(checkinMessages).set({ pose: s.pose, updatedAt: now }).where(eq(checkinMessages.id, s.id));
    }
    await tx.insert(auditLog).values({
      action: "checkin.relabel_pose",
      entity: "checkin_message",
      entityId: messageId,
      meta: { checkinId, from: photo.pose, to: pose },
    });
    return { ok: true, changed: true };
  });
}
