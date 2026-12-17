// The purge: deletes unpaid checkouts (open over 48 hours, pending over 30 days), applications that never became a
// client and are over 12 months old, questions from /ask over 12 months old, and waitlist entries (no intake after 24
// hours, or 12 months on the waitlist), and counts the former clients due for deletion (those are deleted by hand from
// their Check-in settings). Prints counts only, never names. The daily cron (`/api/cron/purge`) runs the same four
// purges.
//   DATABASE_URL="$(scripts/local-db.sh url)" npx tsx scripts/purge.ts             # purge
//   DATABASE_URL="$(scripts/local-db.sh url)" npx tsx scripts/purge.ts --dry-run   # count only
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { postgresUrl } from "../src/db/url";
import * as schema from "../src/db/schema";
import type { Db } from "../src/db/types";
import { countUnpaidCheckouts, purgeUnpaidCheckouts } from "../src/lib/billing/checkout";
import { countWaitlistPurge, purgeWaitlist } from "../src/lib/billing/waitlist";
import { clientsDueForDeletion, countOldApplications, purgeOldApplications } from "../src/lib/people/purge";
import { countOldQuestions, purgeOldQuestions } from "../src/lib/questions/store";

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  if (args.some((a) => a !== "--dry-run")) throw new Error("usage: purge.ts [--dry-run]");
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required");
  const sql = postgres(postgresUrl(url), { max: 1 });
  const db = drizzle(sql, { schema }) as unknown as Db;
  try {
    const now = new Date();
    if (dryRun) {
      console.log(`dry run: unpaid checkouts past their limit (deleted, or waitlist entries put back on the waitlist): ${await countUnpaidCheckouts(db, now)}`);
      console.log(`dry run: applications over 12 months old: ${await countOldApplications(db, now)}`);
      console.log(`dry run: questions over 12 months old: ${await countOldQuestions(db, now)}`);
      console.log(`dry run: waitlist entries past their limit: ${await countWaitlistPurge(db, now)}`);
    } else {
      console.log(`unpaid checkouts deleted or put back on the waitlist: ${await purgeUnpaidCheckouts(db, now)}`);
      console.log(`applications deleted: ${await purgeOldApplications(db, now)}`);
      console.log(`questions deleted: ${await purgeOldQuestions(db, now)}`);
      console.log(`waitlist entries deleted: ${await purgeWaitlist(db, now)}`);
    }
    console.log(`clients due for deletion (listed on the Pipeline page): ${(await clientsDueForDeletion(db, now)).length}`);
  } finally {
    await sql.end();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : "failed");
  process.exit(1);
});
