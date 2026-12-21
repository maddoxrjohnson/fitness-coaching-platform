/**
 * The check-in inbox importer: a long-running process next to the app (not inside the Next server). Every few
 * minutes it imports the WhatsApp chat-export zips in the Drive "Check-in inbox", moves each imported zip to "Done",
 * and puts Done zips older than 7 days in Drive's trash (see src/lib/checkins/drive-inbox.ts). Each pass saves its
 * status, which the dashboard shows. Set up the folders once with `npm run checkins:inbox-setup`.
 *   DATABASE_URL="$(scripts/local-db.sh url)" npm run checkins:inbox                (every 5 minutes until Ctrl+C)
 *   DATABASE_URL=... npm run checkins:inbox -- --once [--retry-now] [--every-minutes 10]
 * --retry-now tries zips that did not import without waiting (e.g. after setting a client's WhatsApp name).
 * After each pass it reads the Daily Tracker of every client with a sheet; a problem there never touches the inbox status.
 * Photos go to PHOTO_DIR (default ~/.local/share/coach-platform/photos), never to Blob: the server's inbox pass imports
 * into Blob against its own database, so this local runner refuses PHOTO_STORE=blob and COACH_ONLY. Output is counts
 * only, never file names. Quitting mid-import (the second Ctrl+C) counts as a cut-off for that zip (MAX_CUT_OFFS).
 */
import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { postgresUrl } from "../src/db/url";
import * as schema from "../src/db/schema";
import type { Db } from "../src/db/types";
import { driveWithToken } from "../src/lib/checkins/drive-client";
import { type InboxStatus, loadInboxFolders, pollInbox } from "../src/lib/checkins/drive-inbox";
import { openDiskPhotoStore } from "../src/lib/photos/disk-store";
import { accessToken, googleConfigDir, loadGoogleApi, printableError, serviceAccountEmails } from "../src/lib/sheets/google-api";
import { readAllTrackers, shouldReadTrackers } from "../src/lib/sheets/tracker-read";

function args() {
  const argv = process.argv.slice(2);
  const once = argv.includes("--once");
  const retryNow = argv.includes("--retry-now");
  const i = argv.indexOf("--every-minutes");
  const minutes = i >= 0 ? Number(argv[i + 1]) : 5;
  const known = new Set(["--once", "--retry-now", "--every-minutes"]);
  const unknown = argv.filter((a, j) => !known.has(a) && !(j === i + 1 && i >= 0));
  if (unknown.length > 0 || !Number.isInteger(minutes) || minutes < 1 || minutes > 60) {
    throw new Error("usage: checkin-inbox.ts [--once] [--retry-now] [--every-minutes 1-60]");
  }
  return { once, retryNow, minutes };
}

const line = (s: InboxStatus | null) =>
  s === null
    ? "another pass is running; skipped"
    : `${s.state}: imported ${s.imported}, waiting ${s.waiting}, other files ${s.otherFiles}, trashed ${s.purged}${s.message ? ` - ${s.message}` : ""}`;

async function main() {
  const { once, retryNow, minutes } = args();
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required (the importer never runs against the demo database)");
  if (process.env.PHOTO_STORE === "blob" || process.env.COACH_ONLY === "1") {
    throw new Error("The local importer writes to the local photo folder only; it never imports into Blob.");
  }
  const dir = googleConfigDir();
  const photoStore = await openDiskPhotoStore();
  const sql = postgres(postgresUrl(url), { max: 2 });
  const db = drizzle(sql, { schema }) as unknown as Db;

  let stopping = false;
  let wake: (() => void) | null = null;
  const stop = () => {
    // A forced quit leaves the pass's lease, so the next start may skip passes for up to 30 minutes.
    if (stopping) process.exit(130);
    stopping = true;
    console.log("stopping after the current zip (press Ctrl+C again to quit now)");
    wake?.();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  try {
    let retryPending = retryNow;
    const holder = randomUUID();
    while (!stopping) {
      let status: InboxStatus | null = null;
      let ran = false;
      try {
        status = await pollInbox({
          db,
          photoStore,
          connect: async () => driveWithToken(await accessToken({ dir })),
          // Read each pass, so setting the folders up does not need a restart.
          folders: await loadInboxFolders({ dir }),
          allowedEmails: await serviceAccountEmails({ dir }),
          retryNow: retryPending,
          shouldStop: () => stopping,
          holder,
        });
        ran = status !== null && !status.stoppedEarly;
        if (once && status === null) process.exitCode = 1;
        console.log(`${new Date().toISOString()} ${line(status)}`);
      } catch (e) {
        // A database error (e.g. Postgres stopped): keep running and try again next time.
        console.log(`${new Date().toISOString()} database problem, trying again later: ${printableError(e).slice(0, 200)}`);
        if (once) process.exitCode = 1;
      }
      // --retry-now holds until a pass has tried every zip.
      if (ran) retryPending = false;
      if (shouldReadTrackers(status, stopping)) {
        try {
          const t = await readAllTrackers(db, () => loadGoogleApi({ dir }), undefined, () => stopping);
          console.log(`${new Date().toISOString()} trackers: read ${t.read}, not started ${t.notStarted}, refused ${t.refused}, failed ${t.failed}, not tried ${t.notTried}${t.signInExpired ? " - sign-in expired" : ""}`);
        } catch {
          // The list of clients could not be read; counted as nothing, and tried again next pass.
          console.log(`${new Date().toISOString()} trackers: not read this pass`);
        }
      }
      if (once || stopping) break;
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, minutes * 60_000);
        wake = () => {
          clearTimeout(t);
          resolve();
        };
      });
      wake = null;
    }
  } finally {
    await sql.end();
  }
}

main().catch((e) => {
  console.error(printableError(e));
  process.exit(1);
});
