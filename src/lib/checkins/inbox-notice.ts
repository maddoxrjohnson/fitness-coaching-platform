import { NOT_CONNECTED_MESSAGE, RENEW_TOKEN_COMMAND } from "../sheets/google-api";
import type { InboxStatus } from "./inbox-status";

export const INBOX_RUN_COMMAND = 'DATABASE_URL="$(scripts/local-db.sh url)" npm run checkins:inbox';
/** One pass that retries waiting exports at once instead of after their back-off. */
export const INBOX_RETRY_NOW_COMMAND = `${INBOX_RUN_COMMAND} -- --once --retry-now`;

/** A pass older than this means the importer has probably stopped. */
export const STALE_MS = 2 * 3_600_000;
/** The same on the server, whose cron runs every 15 minutes. */
export const STALE_DB_MS = 3_600_000;

function ago(iso: string, now: Date): string {
  const minutes = Math.max(0, Math.round((now.getTime() - Date.parse(iso)) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 120) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} hours ago`;
  return `${Math.round(hours / 24)} days ago`;
}

/** `checkNow`: show the "Check inbox now" button (the server's pass, db mode only) instead of a command. */
export type InboxNoticeText = { text: string; command?: string; link?: { href: string; text: string }; checkNow?: true };

/**
 * What the dashboard says about the check-in inbox, or null when there is nothing to say (or no status yet). `store`
 * is where this copy keeps the Google sign-in (`googleStore`): in db mode (the server, whose cron checks every 15
 * minutes) an expired one is renewed on Settings, and a problem, a stale or a waiting inbox offers "Check inbox now",
 * not a command.
 */
export function inboxNotice(status: InboxStatus | null, now: Date, store: "disk" | "db" = "disk"): InboxNoticeText | null {
  if (!status) return null;
  const when = ago(status.checkedAt, now);
  if (status.state === "signin_expired" && store === "db") {
    // The pass saved GoogleNotConnected's message when no connection was ever stored (or it was disconnected).
    if (status.message === NOT_CONNECTED_MESSAGE) {
      return {
        text: `Google is not connected, so check-in exports are not being imported (checked ${when}).`,
        link: { href: "/app/settings#google", text: "Connect Google on Settings" },
      };
    }
    return {
      text: `The Google connection has expired or was removed, so check-in exports are not being imported (checked ${when}).`,
      link: { href: "/app/settings#google", text: "Reconnect Google on Settings" },
    };
  }
  if (status.state === "signin_expired") {
    return {
      text: `Google sign-in has expired, so check-in exports are not being imported (checked ${when}). Run this in a normal terminal and sign in as the coaching account:`,
      command: RENEW_TOKEN_COMMAND,
    };
  }
  if (status.state === "not_set_up" && store === "db") {
    return { text: "The Check-in inbox folders are not set up on this server yet." };
  }
  if (status.state === "not_set_up") return { text: "The Check-in inbox folders are not set up yet.", command: "npm run checkins:inbox-setup" };
  if (status.state === "error") {
    const text = `Check-in inbox problem (checked ${when}): ${status.message ?? "unknown error"}`;
    return store === "db" ? { text, checkNow: true } : { text };
  }
  if (store === "db" && now.getTime() - Date.parse(status.checkedAt) > STALE_DB_MS) {
    return { text: `The Check-in inbox was last checked ${when}. The automatic check may have stopped.`, checkNow: true };
  }
  if (now.getTime() - Date.parse(status.checkedAt) > STALE_MS) {
    return { text: `The Check-in inbox was last checked ${when}. Is the importer running?`, command: INBOX_RUN_COMMAND };
  }
  if (status.waiting > 0) {
    const why = status.reasons.length > 0 ? ` ${status.reasons.map((r) => (/[.!?]$/.test(r) ? r : `${r}.`)).join(" ")}` : "";
    const exports = `${status.waiting} export${status.waiting === 1 ? "" : "s"} in the Check-in inbox did not import yet.${why}`;
    if (store === "db") return { text: `${exports} They are tried again automatically, less often each time. Once the cause is fixed:`, checkNow: true };
    return {
      text: `${exports} They are tried again automatically, less often each time; to try now once the cause is fixed, run:`,
      command: INBOX_RETRY_NOW_COMMAND,
    };
  }
  return null;
}
