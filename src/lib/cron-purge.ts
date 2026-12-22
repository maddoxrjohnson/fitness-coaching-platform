import type { Db } from "../db/types";
import { purgeUnpaidCheckouts } from "./billing/unpaid-checkouts";
import { purgeWaitlist } from "./billing/waitlist";
import { type CronRequest, NO_STORE, refuseCron } from "./cron-auth";
import { errorFields } from "./log/error-fields";
import { recordSiteFailure } from "./log/site-failure";
import { purgeOldApplications } from "./people/purge";
import { purgeOldQuestions } from "./questions/store";

export type CronPurgeInput = CronRequest & {
  isDemo: boolean;
  /** The coach-only copy: the purge runs on the public project only. */
  coachOnly: boolean;
  getDb: () => Promise<Db>;
  now: Date;
};

/** Each purge by its name in the answer, in the order they run. */
const PURGES = { checkouts: purgeUnpaidCheckouts, applications: purgeOldApplications, questions: purgeOldQuestions, waitlist: purgeWaitlist } as const;

/**
 * The daily purge behind `/api/cron/purge`: the unpaid-checkout purge, the 12-month application and question purges,
 * and the waitlist purge (no intake after 24 hours, or 12 months on the waitlist). The
 * scheduler sends `Authorization: Bearer <CRON_SECRET>`. Off (404) without a secret (or one shorter than
 * MIN_CRON_SECRET), in the demo or on the coach-only copy; 401 on a missing or wrong header.
 *
 * Each purge runs on its own, so one that fails never keeps the others from running. Answers with counts only, null for
 * one that failed, and 500 when any did. A failure logs which purge, the error name and string code (SQLSTATE or e.g.
 * ECONNREFUSED) only: a query's message can hold someone's details. It is recorded for the coach's alerts too; when the
 * database itself is down that fails as well, and only the log says so.
 */
export async function cronPurge(i: CronPurgeInput): Promise<Response> {
  const refused = refuseCron(i, i.isDemo || i.coachOnly);
  if (refused) return refused;
  let db: Db;
  try {
    db = await i.getDb();
  } catch (err) {
    console.error("cron purge failed", errorFields(err));
    return new Response("Purge failed", { status: 500, headers: NO_STORE });
  }
  const counts: Partial<Record<keyof typeof PURGES, number | null>> = {};
  for (const name of Object.keys(PURGES) as (keyof typeof PURGES)[]) {
    try {
      counts[name] = await PURGES[name](db, i.now);
    } catch (err) {
      counts[name] = null;
      console.error("cron purge failed", { purge: name, ...errorFields(err) });
      // Recorded at once, not after the others: should a later one hang until the platform stops the run, it is kept.
      try {
        await recordSiteFailure(db, `purge_${name}`, err, i.now);
      } catch (e) {
        console.error("cron purge failure not recorded", { purge: name, ...errorFields(e) });
      }
    }
  }
  return Response.json(counts, { status: Object.values(counts).includes(null) ? 500 : 200, headers: NO_STORE });
}
