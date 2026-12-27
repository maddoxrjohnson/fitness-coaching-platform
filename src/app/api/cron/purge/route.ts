import { connection } from "next/server";
import { getDb } from "@/db/client";
import { billingStripe } from "@/lib/billing/stripe";
import { cronPurge } from "@/lib/cron-purge";
import { isCoachOnly, isDemo } from "@/lib/demo";

/** The daily purge, called by the hosting platform's cron (see vercel.ts). The rules live in `cronPurge`. */
export async function GET(request: Request): Promise<Response> {
  await connection(); // never prerendered: the answer depends on the environment and the clock at request time
  return cronPurge({
    secret: process.env.CRON_SECRET,
    authorization: request.headers.get("authorization"),
    isDemo: isDemo(),
    coachOnly: isCoachOnly(),
    getDb,
    stripe: billingStripe(),
    now: new Date(),
  });
}
