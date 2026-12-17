import { eq, sql } from "drizzle-orm";
import { auditLog, coachSettings } from "../../db/schema";
import type { Db } from "../../db/types";

/**
 * The session epoch, in coach_settings (key `session`, value `{ "epoch": n }`). Every session token carries the epoch
 * it was made under, and a token whose epoch differs from the stored one is signed out. "Sign out everywhere" moves
 * the epoch on. With nothing stored the epoch is 0, the same as a token made before epochs existed, so the sessions
 * open when this shipped kept working until they expired.
 */

export const SESSION_KEY = "session";

/** A stored value that is not a non-negative integer reads as 0. */
export function parseSessionEpoch(value: unknown): number {
  const epoch = typeof value === "object" && value !== null ? (value as Record<string, unknown>).epoch : undefined;
  return typeof epoch === "number" && Number.isSafeInteger(epoch) && epoch >= 0 ? epoch : 0;
}

/** One primary-key read, made once per request that has a validly signed token (auth.ts caches it per render). */
export async function getSessionEpoch(db: Db): Promise<number> {
  const [row] = await db.select({ value: coachSettings.value }).from(coachSettings).where(eq(coachSettings.key, SESSION_KEY));
  return parseSessionEpoch(row?.value);
}

/** Moves the epoch on by one, ending every session made before, with an audit row. Returns the new epoch. */
export async function bumpSessionEpoch(db: Db, now: Date): Promise<number> {
  return db.transaction(async (tx) => {
    // One statement, so two at once each move it on; a malformed stored value starts again from 0.
    const [row] = await tx
      .insert(coachSettings)
      .values({ key: SESSION_KEY, value: { epoch: 1 }, updatedAt: now })
      .onConflictDoUpdate({
        target: coachSettings.key,
        set: {
          value: sql`jsonb_build_object('epoch', case when jsonb_typeof(${coachSettings.value} -> 'epoch') = 'number'
            and (${coachSettings.value} ->> 'epoch')::numeric >= 0 then floor((${coachSettings.value} ->> 'epoch')::numeric)::bigint + 1 else 1 end)`,
          updatedAt: now,
        },
      })
      .returning({ value: coachSettings.value });
    const epoch = parseSessionEpoch(row?.value);
    await tx.insert(auditLog).values({ at: now, action: "auth.sign_out_everywhere", entity: "session", meta: { epoch } });
    return epoch;
  });
}

/**
 * A successful sign-in: an audit row (the coach alerts name each one) holding the time and the epoch only, never the
 * address. Returns the epoch for the new token.
 */
export async function recordSignIn(db: Db, now: Date): Promise<number> {
  const epoch = await getSessionEpoch(db);
  await db.insert(auditLog).values({ at: now, action: "auth.sign_in", entity: "session", meta: { epoch } });
  return epoch;
}
