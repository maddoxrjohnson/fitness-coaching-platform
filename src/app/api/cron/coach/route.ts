import { connection } from "next/server";
import { getDb } from "@/db/client";
import { runCoachPass, inboxEnabled, serverPassDeps } from "@/lib/checkins/coach-pass";
import { cronCoach } from "@/lib/cron-coach";
import { isDemo, isSiteOnly } from "@/lib/demo";
import { googleStore } from "@/lib/google/env";

// Vercel Pro's longest function with Fluid Compute. A pass stops about a minute before it, between zips or clients,
// and the next run carries on.
export const maxDuration = 800;
const STOP_BEFORE_END_MS = 60_000;
/** No Google call runs past this point before the limit (each call's timeout is cut to it). */
const CALLS_END_BEFORE_END_MS = 15_000;

/** The coach project's 15-minute check-in pass, called by the hosting platform's cron (see vercel.ts). The rules live in `cronCoach`. */
export async function GET(request: Request): Promise<Response> {
  await connection(); // never prerendered: the answer depends on the environment and the clock at request time
  const end = Date.now() + maxDuration * 1000;
  let googleDb: boolean;
  try {
    googleDb = googleStore() === "db";
  } catch {
    googleDb = false;
  }
  return cronCoach({
    secret: process.env.CRON_SECRET,
    authorization: request.headers.get("authorization"),
    isDemo: isDemo(),
    siteOnly: isSiteOnly(),
    googleDb,
    inboxEnabled: inboxEnabled(),
    getDb,
    pass: async (db, deadline) => runCoachPass(await serverPassDeps(db, { deadline, until: new Date(end - CALLS_END_BEFORE_END_MS) })),
    deadline: new Date(end - STOP_BEFORE_END_MS),
  });
}
