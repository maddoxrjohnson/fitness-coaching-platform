/**
 * The coach alert email: one plain-text message from the connected Google account to itself, sent with Gmail's
 * users.messages.send (the gmail.send scope asked for at Connect Google). There is no recipient field: To and From are
 * both the address stored with the connection, so a client can never be sent anything.
 */
import type { Db } from "../../db/types";
import { GOOGLE_SCOPES } from "../google/oauth-state";
import { getGoogleConnection } from "../google/store";
import { GoogleNotConnected, GoogleTokenExpired, accessToken, callSignal, printableError } from "../sheets/google-api";
import type { AlertItem } from "./collect";

export const GMAIL_SEND_URL = "https://gmail.googleapis.com/gmail/v1/users/me/messages/send";
/** The longest one send may take. */
export const SEND_CALL_MS = 30_000;

export const TEST_SUBJECT = "777 coach: test alert";
export const TEST_BODY = "This is a test alert from the 777 coach dashboard. Alerts reach you here.";
export const FOOTER = "Sent by the 777 coach dashboard to itself, from the connected Google account.";
/** The fixed message for a send that failed because Google is not connected or the connection expired. */
export const RECONNECT_MESSAGE = "Google needs reconnecting";
/** The fixed message when the alerts pass itself failed (a database error, say) before or around a send. */
export const ALERTS_CHECK_FAILED = "the alerts check failed";

export type AlertEmail = { subject: string; body: string };

/** "Send a test alert" on Settings: a fixed message, never recorded as an alert. */
export const testAlertEmail = (): AlertEmail => ({ subject: TEST_SUBJECT, body: [TEST_BODY, "", "--", FOOTER].join("\n") });

/** An email address in its plain form (a name, an at sign and a dotted domain), with no spaces, line breaks or characters that could start another header. */
const ADDRESS = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;

export function validAddress(email: string): boolean {
  return email.length <= 254 && ADDRESS.test(email);
}

/**
 * Names come from the client record, or from a visitor on /ask: control characters (C0 and C1, U+0085 included) and
 * line and paragraph separators become spaces, so each item stays on one line, and so do format characters (Unicode Cf:
 * bidirectional marks, embeddings, overrides and isolates, zero-width characters, U+FEFF), so a name cannot reorder how
 * the rest of its line, the link included, is shown, nor hide a character in it. A space after each dot or dot
 * look-alike and before "//" keeps a name that holds a web address from becoming a link in the coach's mail.
 */
const oneLine = (text: string) =>
  text
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ")
    .replace(/([.\u2024\u3002\ufe52\uff0e\uff61])(?=\S)/gu, "$1 ")
    .replace(/\/\//g, " //")
    .trim()
    .slice(0, 80);

const fmtDay = (day: string) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(new Date(`${day}T12:00:00Z`));

function fmtAt(at: Date, timeZone: string, time = false): string {
  const parts: Intl.DateTimeFormatOptions = { weekday: "short", day: "numeric", month: "short", ...(time ? { hour: "2-digit", minute: "2-digit" } : {}) };
  try {
    return new Intl.DateTimeFormat("en-GB", { timeZone, ...parts }).format(at);
  } catch {
    return new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...parts }).format(at);
  }
}

/**
 * The subject and body for `items`: one line each with the date (a check-in's due day, else the event's date in
 * `timeZone`, with the time for a sign-in), the client's name, what happened and a link into the coach app at `origin`.
 */
export function alertEmail(items: readonly AlertItem[], origin: string, timeZone: string): AlertEmail {
  const n = items.length;
  const lines = items.map((i) => {
    const date = i.day ? fmtDay(i.day) : i.at ? fmtAt(i.at, timeZone, i.time) : "";
    const who = i.name ? `${oneLine(i.name)}: ` : "";
    return `${date}  ${who}${i.what}  ${origin}${i.link}`;
  });
  return { subject: `777 coach: ${n} new thing${n === 1 ? "" : "s"}`, body: [...lines, "", "--", FOOTER, `Settings: ${origin}/app/settings`].join("\n") };
}

/** The RFC 2822 date, e.g. "Tue, 24 Nov 2026 12:00:00 +0000". */
const rfcDate = (d: Date) => d.toUTCString().replace(/GMT$/, "+0000");

/**
 * The message as Gmail's `raw` (base64url of the RFC 2822 text). The body travels as base64, so nothing in it can
 * become a header; the address and subject are checked to hold no line breaks.
 */
export function alertMime(o: { from: string; subject: string; body: string; date: Date }): string {
  if (!validAddress(o.from)) throw new Error("The connected Google account's address cannot be used to send alerts.");
  if (!/^[\x20-\x7e]{1,200}$/.test(o.subject)) throw new Error("An alert subject must be plain text on one line.");
  const body = Buffer.from(o.body.replace(/\r?\n/g, "\r\n"), "utf8")
    .toString("base64")
    .replace(/.{76}/g, "$&\r\n")
    .replace(/\r\n$/, "");
  const text = [
    `From: ${o.from}`,
    `To: ${o.from}`,
    `Subject: ${o.subject}`,
    `Date: ${rfcDate(o.date)}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    body,
    "",
  ].join("\r\n");
  return Buffer.from(text, "utf8").toString("base64url");
}

/**
 * Sends one alert email from `from` to itself. Throws on any failure: the address is refused before any Google call,
 * and a refused send's error holds Gmail's status only, never the response text.
 */
export async function sendAlertEmail(o: {
  accessToken: () => Promise<string>;
  from: string;
  subject: string;
  body: string;
  fetch?: typeof fetch;
  until?: Date;
  now?: Date;
}): Promise<void> {
  const raw = alertMime({ from: o.from, subject: o.subject, body: o.body, date: o.now ?? new Date() });
  const token = await o.accessToken();
  const res = await (o.fetch ?? fetch)(GMAIL_SEND_URL, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ raw }),
    signal: callSignal(SEND_CALL_MS, o.until),
  });
  if (!res.ok) {
    const { error } = (await res.json().catch(() => ({}))) as { error?: { status?: unknown } };
    const status = typeof error?.status === "string" && /^[A-Z_]{1,40}$/.test(error.status) ? ` ${error.status}` : "";
    throw new Error(`Gmail refused the alert (${res.status}${status}).`);
  }
}

/** Sends one alert; throws on any failure. */
export type AlertSend = (email: AlertEmail) => Promise<void>;

/**
 * The real sender on the server: from the stored connection's address to itself, with a fresh access token. No
 * connection is `GoogleNotConnected`; one granted without gmail.send needs reconnecting, so it is `GoogleTokenExpired`.
 */
export function googleAlertSender(db: Db, limits: { until?: Date } = {}): AlertSend {
  return async ({ subject, body }) => {
    const connection = await getGoogleConnection(db);
    if (connection === null) throw new GoogleNotConnected();
    if (connection === "malformed") throw new GoogleTokenExpired("db");
    if (!connection.scopes.includes(GOOGLE_SCOPES.gmail_send)) throw new GoogleTokenExpired("db", "The Google connection cannot send email. Reconnect Google on Settings.");
    await sendAlertEmail({ accessToken: () => accessToken({ db }), from: connection.email, subject, body, until: limits.until });
  };
}

/** A send failure as the dashboard shows it: a fixed message when Google needs reconnecting, else a short redacted one. */
export function alertErrorText(e: unknown): string {
  if (e instanceof GoogleTokenExpired) return RECONNECT_MESSAGE;
  // Shown inside brackets in a sentence, so without a closing full stop.
  return printableError(e).slice(0, 200).replace(/\.$/, "");
}
