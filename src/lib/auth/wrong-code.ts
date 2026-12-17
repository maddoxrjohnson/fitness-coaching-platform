import { eq, sql } from "drizzle-orm";
import { coachSettings } from "../../db/schema";
import type { Db } from "../../db/types";

/**
 * Sign-in attempts whose password was right but whose code was wrong or already used, in coach_settings (key
 * `wrong_code`, value `{ count, since, lastAt }` with ISO times). One run of them is an episode: it starts with the
 * first such attempt and ends after a day without one. At WRONG_CODE_ALERT_AT attempts the coach alerts name it once
 * (collect.ts keys the item by `since`), since it means someone else knows the password.
 *
 * The coach mistyping a code now and then should not alert, so a successful sign-in forgets an episode still below
 * the threshold; one at or past it stays until it goes quiet, so its alert is not lost.
 */

export const WRONG_CODE_KEY = "wrong_code";
export const WRONG_CODE_ALERT_AT = 3;
/** A day without an attempt ends the episode; the next attempt starts a new one (and a new alert at the threshold). */
export const WRONG_CODE_QUIET_MS = 86_400_000;

export type WrongCode = { count: number; since: string; lastAt: string };

const isIso = (v: unknown): v is string => typeof v === "string" && !Number.isNaN(Date.parse(v));

export function parseWrongCode(value: unknown): WrongCode | null {
  const v = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  const { count, since, lastAt } = v;
  if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 1 || !isIso(since) || !isIso(lastAt)) return null;
  return { count, since, lastAt };
}

export async function getWrongCode(db: Db): Promise<WrongCode | null> {
  const [row] = await db.select({ value: coachSettings.value }).from(coachSettings).where(eq(coachSettings.key, WRONG_CODE_KEY));
  return parseWrongCode(row?.value);
}

/** Counts one attempt, in one statement: a new episode when there is none, it went quiet, or the stored value is malformed. */
export async function recordWrongCode(db: Db, now: Date): Promise<void> {
  const at = now.toISOString();
  const quietFrom = new Date(now.getTime() - WRONG_CODE_QUIET_MS).toISOString();
  const v = coachSettings.value;
  const ongoing = sql`jsonb_typeof(${v} -> 'count') = 'number' and jsonb_typeof(${v} -> 'since') = 'string'
    and jsonb_typeof(${v} -> 'lastAt') = 'string' and ${v} ->> 'lastAt' > ${quietFrom}`;
  await db
    .insert(coachSettings)
    .values({ key: WRONG_CODE_KEY, value: { count: 1, since: at, lastAt: at }, updatedAt: now })
    .onConflictDoUpdate({
      target: coachSettings.key,
      set: {
        value: sql`case when ${ongoing}
          then jsonb_build_object('count', (${v} ->> 'count')::numeric + 1, 'since', ${v} -> 'since', 'lastAt', ${at}::text)
          else excluded.value end`,
        updatedAt: now,
      },
    });
}

/** After a successful sign-in: forgets an episode below the alert threshold (the coach's own mistyped codes). */
export async function forgetWrongCodeBelowAlert(db: Db): Promise<void> {
  await db.execute(sql`
    delete from coach_settings where key = ${WRONG_CODE_KEY}
      and not (jsonb_typeof(value -> 'count') = 'number' and (value ->> 'count')::numeric >= ${WRONG_CODE_ALERT_AT})`);
}
