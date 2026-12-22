import type { Db } from "../db/types";
import type { CoachPassResult } from "./checkins/coach-pass";
import { type CronRequest, NO_STORE, refuseCron } from "./cron-auth";
import { errorFields } from "./log/error-fields";

export type CronCoachInput = CronRequest & {
  isDemo: boolean;
  /** The public-only copy: the coach pass runs on the coach project only. */
  siteOnly: boolean;
  /** Google settings are kept in the database (`googleStore` "db"; false when GOOGLE_STORE is invalid). */
  googleDb: boolean;
  /** INBOX_ENABLED is exactly "1" (production only). */
  inboxEnabled: boolean;
  getDb: () => Promise<Db>;
  /** One pass that stops at `deadline` (`runCoachPass` with the server's deps). */
  pass: (db: Db, deadline: Date) => Promise<CoachPassResult>;
  /** When the pass must stop: about a minute before the function's maxDuration. */
  deadline: Date;
};

/**
 * The coach project's 15-minute pass behind `/api/cron/coach`: the check-in inbox, then the trackers. The scheduler
 * sends `Authorization: Bearer <CRON_SECRET>`. Off (404) without a secret (or one shorter than MIN_CRON_SECRET), in the
 * demo, on the public-only copy, or where Google is not kept in the database; 401 on a missing or wrong header. With
 * INBOX_ENABLED unset (the dev copy, on the trial database) it answers `{ inbox: "off" }` and does nothing. Answers
 * with counts only (`{ busy: true }` when another pass holds the lease), and a failure logs the error name and string
 * code only.
 */
export async function cronCoach(i: CronCoachInput): Promise<Response> {
  const refused = refuseCron(i, i.isDemo || i.siteOnly || !i.googleDb);
  if (refused) return refused;
  if (!i.inboxEnabled) return Response.json({ inbox: "off" }, { headers: NO_STORE });
  try {
    const result = await i.pass(await i.getDb(), i.deadline);
    if (!result.ran) return Response.json({ busy: true }, { headers: NO_STORE });
    return Response.json(result, { headers: NO_STORE });
  } catch (err) {
    console.error("cron coach failed", errorFields(err));
    return new Response("Coach pass failed", { status: 500, headers: NO_STORE });
  }
}
