import { createHash, timingSafeEqual } from "node:crypto";
import type { Db } from "../db/types";
import { purgeUnpaidCheckouts } from "./billing/checkout";
import { purgeWaitlist } from "./billing/waitlist";
import { errorFields } from "./log/error-fields";
import { purgeOldApplications } from "./people/purge";
import { purgeOldQuestions } from "./questions/store";

export type CronPurgeInput = {
  /** CRON_SECRET; unset or shorter than MIN_CRON_SECRET turns the route off. */
  secret: string | undefined;
  /** The request's Authorization header. */
  authorization: string | null;
  isDemo: boolean;
  /** The coach-only copy: the purge runs on the public project only. */
  coachOnly: boolean;
  getDb: () => Promise<Db>;
  now: Date;
};

/** A shorter CRON_SECRET counts as unset, so a weak value never opens the route. */
export const MIN_CRON_SECRET = 16;

/** Compares hashes, so the check takes the same time whatever the header holds, its length included. */
export function sameSecret(given: string, expected: string): boolean {
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

/**
 * The daily purge behind `/api/cron/purge`: the unpaid-checkout purge, the 12-month application and question purges,
 * and the waitlist purge (no intake after 24 hours, or 12 months on the waitlist). The
 * scheduler sends `Authorization: Bearer <CRON_SECRET>`. Off (404) without a secret (or one shorter than
 * MIN_CRON_SECRET), in the demo or on the coach-only copy; 401 on a missing or wrong header. Answers with counts only,
 * and a failure logs the error name and string code (SQLSTATE or e.g. ECONNREFUSED) only: a query's message can hold
 * someone's details.
 */
export async function cronPurge(i: CronPurgeInput): Promise<Response> {
  const noStore = { "cache-control": "no-store" };
  if (!i.secret || i.secret.length < MIN_CRON_SECRET || i.isDemo || i.coachOnly) return new Response("Not found", { status: 404, headers: noStore });
  if (!sameSecret(i.authorization ?? "", `Bearer ${i.secret}`)) return new Response("Unauthorized", { status: 401, headers: noStore });
  try {
    const db = await i.getDb();
    const checkouts = await purgeUnpaidCheckouts(db, i.now);
    const applications = await purgeOldApplications(db, i.now);
    const questions = await purgeOldQuestions(db, i.now);
    const waitlist = await purgeWaitlist(db, i.now);
    return Response.json({ checkouts, applications, questions, waitlist }, { headers: noStore });
  } catch (err) {
    console.error("cron purge failed", errorFields(err));
    return new Response("Purge failed", { status: 500, headers: noStore });
  }
}
