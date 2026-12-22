/**
 * What the coach alerts could say this pass (run.ts sends them): check-ins missed, overdue or incomplete, payment
 * events, terms paid once that are about to end, failures on the public site, new intakes, new questions from the site, new waitlist entries, inbox problems, sign-in events and clients due for deletion, each
 * with a stable key so it is sent once. Items already in coach_alerts_sent are left out. Lines hold a client's (or an
 * asker's) name, fixed words and dates only: no health data, amounts, messages, question text, email addresses, file
 * names or reasons text.
 */
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { auditLog, checkouts, clients, coachAlertsSent, intakes, questions } from "../../db/schema";
import type { Db } from "../../db/types";
import { isUuid } from "../../db/uuid";
import { type InboxStatus, getInboxStatus } from "../checkins/inbox-status";
import { listClients } from "../dashboard/queries";
import { CALL } from "../intake/questions";
import type { ClientStatus } from "../dashboard/status";
import { WRONG_CODE_ALERT_AT, getWrongCode } from "../auth/wrong-code";
import { termsEnding } from "../billing/summary";
import type { SiteFailure } from "../log/site-failure";
import { type DueForDeletion, clientsDueForDeletion } from "../people/purge";
import { plural } from "../plural";
import type { AlertsState, InboxAlertKind, InboxEpisodes } from "./state";

export type AlertItem = {
  /** For example `checkin:<client id>:<day>:missed` or `audit:<audit id>`; ids and dates only. */
  key: string;
  kind: "checkin" | "payment" | "intake" | "question" | "waitlist" | "inbox" | "signin" | "retention" | "site";
  clientId: string | null;
  /** The client's name (an asker's, for a question; a waitlister's, for a waitlist entry), or a fixed phrase; null when the line names no one. */
  name: string | null;
  /** What happened, in fixed words. */
  what: string;
  /** The coach app path the line links to (no origin). */
  link: string;
  /** A check-in's due day (a client-local date, YYYY-MM-DD); null for events, which carry `at`. */
  day: string | null;
  at: Date | null;
  /** The line shows `at`'s time of day as well as its date. */
  time?: boolean;
};

type Collected = {
  /**
   * New items, not yet sent: check-ins, then payments and sign-ins, terms about to end, intakes, questions, waitlist entries, the inbox,
   * wrong codes and deletions due.
   */
  items: AlertItem[];
  /** The newest payment, sign-in or site failure audit row looked at (sent or not), for the cursor; null when there were none. */
  maxAuditAt: Date | null;
  /** The inbox problems going on now, by kind, each kept from `state` while it lasts (see `nextInboxEpisodes`). */
  inboxEpisodes: InboxEpisodes;
};

/** Payment and sign-in audit rows are looked at from this long before the cursor, for rows whose transaction committed late. */
const AUDIT_OVERLAP_MS = 3_600_000;
/**
 * Never further back than this, well inside the 180 days sent keys are kept (run.ts), so a row whose key was pruned is
 * never looked at again.
 */
const AUDIT_LOOKBACK_MS = 170 * 86_400_000;

const REMOVED_CLIENT = "A client (since removed)";

/**
 * The most unanswered questions one pass looks at, the newest first. Anyone can post to /ask, so a flood (from many
 * addresses, past the per-address limit and BotID) must not grow the pass, the email or the sent-keys lookup without
 * bound; older ones past the cap are alerted only once newer ones are answered and they come back into the newest 50,
 * and all of them are on the Questions page and in the nav count.
 */
const QUESTION_ALERT_CAP = 50;

/** The most waitlist entries one pass looks at, the newest first, for the same reason as QUESTION_ALERT_CAP. */
const WAITLIST_ALERT_CAP = 50;

const CHECKIN_WHAT: Record<ClientStatus["openDays"][number]["state"], string> = {
  missed: "missed their check-in",
  overdue: "check-in overdue",
  incomplete: "check-in incomplete",
};

const PAYMENT_ACTIONS = ["checkout.paid", "checkout.payment_failed", "checkout.lost", "billing.lapsed", "subscription.status"] as const;
/** The Stripe session id is an id, not a person's detail; one not in Stripe's shape is left out of the line. */
const LOST_CHECKOUT_WHAT = (session: unknown) =>
  `A sign-up's checkout was already deleted when Stripe reported it paid: look up ${
    typeof session === "string" && /^cs_[A-Za-z0-9_]{1,255}$/.test(session) ? `session ${session}` : "the session"
  } in Stripe`;
/** Paid a checkout while an earlier plan still renews (sessionPaid, src/lib/billing/session-events.ts). */
const ALSO_RENEWING_WHAT = new Map<unknown, string>([
  [true, "paid again while another plan is still renewing. Billing on their page lists the plans: cancel or refund one in Stripe"],
  ["archived", "new paid client, but an archived client with the same email has a plan still renewing. Search their email in Stripe and cancel it if they don't want both"],
]);
/** Something failed on the public site, at most one row per kind in six hours (src/lib/log/site-failure.ts). */
const SITE_FAILED_ACTION = "site.failed";
const PURGE_FAILED = (what: string) => `Website: the daily clean-up could not delete ${what}. It tries again the next day`;
const SITE_FAILED: Record<SiteFailure, { what: string; link: string }> = {
  checkout: { what: "Website: a visitor could not start paying. Try the checkout yourself", link: "/app/pipeline" },
  offer: { what: "Website: someone offered a spot could not open their payment page", link: "/app/questions#waitlist" },
  question: { what: "Website: a question could not be sent", link: "/app/questions" },
  intake: { what: "Website: an intake form could not be saved", link: "/app/pipeline" },
  webhook: { what: "Website: a payment update from Stripe could not be saved. Stripe keeps trying for about 3 days", link: "/app/pipeline" },
  purge_checkouts: { what: PURGE_FAILED("unpaid checkouts"), link: "/app/pipeline" },
  purge_applications: { what: PURGE_FAILED("applications over 12 months old"), link: "/app/pipeline" },
  purge_questions: { what: PURGE_FAILED("questions over 12 months old"), link: "/app/questions" },
  purge_waitlist: { what: PURGE_FAILED("old or unfinished waitlist entries"), link: "/app/questions#waitlist" },
};
const SHORT_CODE = /^[A-Za-z0-9_]{1,60}$/;
/** The error's name and code, in brackets, for finding it in the logs; only in their own short shape. */
const errorText = (meta: Record<string, unknown>) => {
  const parts = [meta.error, meta.code].filter((v): v is string => typeof v === "string" && SHORT_CODE.test(v));
  return parts.length > 0 ? ` (${parts.join(", ")})` : "";
};
/** A successful coach sign-in (auth/session-epoch.ts), alerted each time so one that was not him is noticed. */
const SIGN_IN_ACTION = "auth.sign_in";

const NEW_SIGN_IN_WHAT = "New sign-in to the coach dashboard. If it was not you, use Sign out everywhere on Settings and change the password";
const WRONG_CODE_WHAT = (count: number) =>
  `Sign-in: ${count} attempts since then had the right password but a wrong code. Someone knows the password: change it`;

const SUBSCRIPTION_WHAT: Record<string, string> = {
  cancelling: "plan set to cancel",
  past_due: "payment past due",
  unpaid: "plan unpaid",
  ended: "plan ended",
};

const INBOX_WHAT = (kind: InboxAlertKind, waiting: number): string =>
  kind === "signin_expired"
    ? "Check-in inbox: Google needs reconnecting, so exports are not being imported"
    : kind === "error"
      ? "Check-in inbox: a problem stopped the check (Settings says what)"
      : `Check-in inbox: ${plural(waiting, "export")} did not import yet`;

const fmtDate = (day: string) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" }).format(new Date(`${day}T12:00:00Z`));

const RETENTION_WHAT: Record<DueForDeletion["kind"], (date: string) => string> = {
  ended: (date) => `due for deletion, coaching ended ${fmtDate(date)}`,
  never_started: (date) => `due for deletion, never started, added ${fmtDate(date)}`,
  inactive: (date) => `due for deletion, no activity since ${fmtDate(date)} (check coaching has ended)`,
};

const metaOf = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {});

export async function collectAlerts(db: Db, now: Date, state: AlertsState): Promise<Collected> {
  const items: AlertItem[] = [];

  // Check-ins: every open due day in the last week, not only the one the dashboard shows, so one export showing
  // several missed days names them all. The state is in the key, so a day going from overdue to missed alerts again.
  for (const c of await listClients(db, now)) {
    for (const d of c.status.openDays) {
      items.push({ key: `checkin:${c.id}:${d.date}:${d.state}`, kind: "checkin", clientId: c.id, name: c.name, what: CHECKIN_WHAT[d.state], link: `/app?client=${c.id}`, day: d.date, at: null });
    }
  }

  // Payments, sign-ins and site failures: audit rows from an hour before the cursor (before now on the first run); dedupe is by key.
  const cursor = state.auditCursor ? new Date(state.auditCursor) : now;
  const from = new Date(Math.max(cursor.getTime() - AUDIT_OVERLAP_MS, now.getTime() - AUDIT_LOOKBACK_MS));
  const rows = await db
    .select({ id: auditLog.id, at: auditLog.at, action: auditLog.action, entityId: auditLog.entityId, meta: auditLog.meta })
    .from(auditLog)
    .where(and(inArray(auditLog.action, [...PAYMENT_ACTIONS, SIGN_IN_ACTION, SITE_FAILED_ACTION]), gt(auditLog.at, from)))
    .orderBy(asc(auditLog.at), asc(auditLog.id));
  let maxAuditAt: Date | null = null;
  for (const r of rows) if (!maxAuditAt || r.at > maxAuditAt) maxAuditAt = r.at;
  const clientOf = (r: (typeof rows)[number]): string | null => {
    if (r.action === "checkout.payment_failed" || r.action === "checkout.lost" || r.action === SITE_FAILED_ACTION) return null; // never a client's id
    const id = r.action === "checkout.paid" ? metaOf(r.meta).clientId : r.entityId;
    return typeof id === "string" && isUuid(id) ? id : null;
  };
  const ids = [...new Set(rows.map(clientOf).filter((id): id is string => id !== null))];
  const names = new Map(
    ids.length === 0 ? [] : (await db.select({ id: clients.id, name: clients.displayName }).from(clients).where(inArray(clients.id, ids))).map((c) => [c.id, c.name]),
  );
  for (const r of rows) {
    const key = `audit:${r.id}`;
    if (r.action === SIGN_IN_ACTION) {
      items.push({ key, kind: "signin", clientId: null, name: null, what: NEW_SIGN_IN_WHAT, link: "/app/settings#sessions", day: null, at: r.at, time: true });
      continue;
    }
    if (r.action === SITE_FAILED_ACTION) {
      const meta = metaOf(r.meta);
      const failed = typeof meta.what === "string" && Object.hasOwn(SITE_FAILED, meta.what) ? SITE_FAILED[meta.what as SiteFailure] : null;
      if (!failed) continue;
      items.push({ key, kind: "site", clientId: null, name: null, what: `${failed.what}${errorText(meta)}`, link: failed.link, day: null, at: r.at, time: true });
      continue;
    }
    if (r.action === "checkout.payment_failed") {
      items.push({ key, kind: "payment", clientId: null, name: null, what: "A new sign-up's bank payment failed", link: "/app/pipeline", day: null, at: r.at });
      continue;
    }
    // A paid Stripe session whose checkout was already deleted (src/lib/billing/events.ts): nothing here names the payer.
    if (r.action === "checkout.lost") {
      items.push({ key, kind: "payment", clientId: null, name: null, what: LOST_CHECKOUT_WHAT(metaOf(r.meta).session), link: "/app/pipeline", day: null, at: r.at });
      continue;
    }
    let what: string;
    if (r.action === "checkout.paid") what = ALSO_RENEWING_WHAT.get(metaOf(r.meta).alsoRenewing) ?? "new paid client";
    else if (r.action === "billing.lapsed") what = "renewal payment failed";
    else {
      const to = metaOf(r.meta).to;
      if (typeof to !== "string" || !SUBSCRIPTION_WHAT[to]) continue;
      what = SUBSCRIPTION_WHAT[to];
    }
    const clientId = clientOf(r);
    const name = clientId ? names.get(clientId) : undefined;
    items.push({
      key,
      kind: "payment",
      clientId: name ? clientId : null,
      name: name ?? REMOVED_CLIENT,
      what,
      link: name ? `/app?client=${clientId}#billing` : "/app",
      day: null,
      at: r.at,
    });
  }

  // Paid time that ends within a week and does not renew. The date is in the key, so each term alerts once, and the next
  // one again. The coach writes to the client himself, so it says when to pay: a plan that renews starts the day it is
  // paid, and paid before the last day it would cover days already paid for (sessionPaid, ../billing/session-events).
  for (const c of await termsEnding(db, now)) {
    items.push({
      key: `ending:${c.id}:${c.paidThrough}`,
      kind: "payment",
      clientId: c.id,
      name: c.name,
      what:
        `coaching is paid through ${fmtDate(c.paidThrough)} and does not renew. Message them about what's next. ` +
        `A term paid once is added to the time left; a plan that renews starts the day they pay, so they should start one on ${fmtDate(c.paidThrough)}, not before`,
      link: `/app?client=${c.id}#billing`,
      day: null,
      at: now,
    });
  }

  // Intakes: linked to a client and not marked read, as the dashboard's notice counts them. Of the answers only the
  // video call one is read, to say a call was asked for; the times and the rest stay in the app.
  const fresh = await db
    .select({ id: intakes.id, clientId: clients.id, name: clients.displayName, at: intakes.submittedAt, call: sql<string | null>`${intakes.answers}->>${CALL}` })
    .from(intakes)
    .innerJoin(clients, eq(clients.id, intakes.clientId))
    .where(and(isNotNull(intakes.clientId), isNull(intakes.seenAt)))
    .orderBy(asc(intakes.submittedAt), asc(intakes.id));
  for (const i of fresh) {
    items.push({ key: `intake:${i.id}`, kind: "intake", clientId: i.clientId, name: i.name, what: i.call === "yes" ? "new intake, asks for a video call" : "new intake", link: `/app?client=${i.clientId}#intake`, day: null, at: i.at });
  }

  // Questions from the site's /ask page not yet marked answered, at most QUESTION_ALERT_CAP (the newest), listed oldest
  // first. The line names the asker only, and whether they asked for a free call: the question, the call times and the
  // email address stay on the Questions page.
  const asked = await db
    .select({ id: questions.id, name: questions.name, at: questions.createdAt, call: sql<boolean>`${questions.callTimes} is not null` })
    .from(questions)
    .where(isNull(questions.answeredAt))
    .orderBy(desc(questions.createdAt), desc(questions.id))
    .limit(QUESTION_ALERT_CAP);
  for (const q of asked.reverse()) {
    items.push({ key: `question:${q.id}`, kind: "question", clientId: null, name: q.name, what: q.call ? "asked for a free call" : "asked a question", link: "/app/questions", day: null, at: q.at });
  }

  // Waitlist entries whose intake is in (the form joined them to the queue), at most WAITLIST_ALERT_CAP (the newest),
  // listed oldest first. Their intakes have no client, so the intake lines above never name them. The line names the
  // waitlister only: the answers, plan and contact details stay on the Questions page.
  const joined = await db
    .select({ id: checkouts.id, name: checkouts.name, at: intakes.submittedAt })
    .from(checkouts)
    .innerJoin(intakes, eq(intakes.checkoutId, checkouts.id))
    .where(eq(checkouts.status, "waitlist"))
    .orderBy(desc(intakes.submittedAt), desc(checkouts.id))
    .limit(WAITLIST_ALERT_CAP);
  for (const w of joined.reverse()) {
    items.push({ key: `waitlist:${w.id}`, kind: "waitlist", clientId: null, name: w.name, what: "joined the waitlist", link: "/app/questions#waitlist", day: null, at: w.at });
  }

  // The inbox: each problem keeps the pass that first saw it, so it alerts once while it lasts.
  const status = await getInboxStatus(db);
  const inboxEpisodes = nextInboxEpisodes(state.inboxEpisodes, status);
  const kind: InboxAlertKind | null =
    status?.state === "signin_expired" ? "signin_expired" : status?.state === "error" ? "error" : status?.state === "ok" && inboxEpisodes.waiting ? "waiting" : null;
  const since = kind ? inboxEpisodes[kind] : undefined;
  if (status && kind && since) {
    const at = new Date(since);
    items.push({
      key: `inbox:${kind}:${since}`,
      kind: "inbox",
      clientId: null,
      name: null,
      what: INBOX_WHAT(kind, status.waiting),
      link: "/app/settings",
      day: null,
      at: Number.isNaN(at.getTime()) ? now : at,
    });
  }

  // Right password, wrong code: once per episode (auth/wrong-code.ts) when it reaches the threshold, dated from its start.
  const wrong = await getWrongCode(db);
  if (wrong && wrong.count >= WRONG_CODE_ALERT_AT) {
    items.push({
      key: `signin:wrong-code:${wrong.since}`,
      kind: "signin",
      clientId: null,
      name: null,
      what: WRONG_CODE_WHAT(wrong.count),
      link: "/app/settings#sessions",
      day: null,
      at: new Date(wrong.since),
      time: true,
    });
  }

  // Clients due for deletion under the privacy policy (people/purge.ts), as on the Pipeline page. The coach deletes them
  // himself from the link. The kind and date are in the key, so a client who comes back and ends again alerts again.
  for (const d of await clientsDueForDeletion(db, now)) {
    items.push({
      key: `retention:${d.id}:${d.kind}:${d.date}`,
      kind: "retention",
      clientId: d.id,
      name: d.name,
      what: RETENTION_WHAT[d.kind](d.date),
      link: `/app/clients/${d.id}/checkins/settings#delete`,
      day: null,
      at: now,
    });
  }

  const keys = items.map((i) => i.key);
  const sent = new Set(
    keys.length === 0 ? [] : (await db.select({ key: coachAlertsSent.key }).from(coachAlertsSent).where(inArray(coachAlertsSent.key, keys))).map((r) => r.key),
  );
  return { items: items.filter((i) => !sent.has(i.key)), maxAuditAt, inboxEpisodes };
}

/**
 * The inbox problems after this pass. Google needing reconnecting and a problem stopping the check last until a pass
 * reads the inbox fine; waiting exports last until a fine pass finds none waiting, so a problem in between does not
 * make the same waiting export alert again. A pass that stopped early (out of time) starts no waiting problem, since
 * the exports it left were not tried, but keeps one already going. No status, or folders not set up, clears them all.
 */
function nextInboxEpisodes(prev: InboxEpisodes, status: InboxStatus | null): InboxEpisodes {
  if (!status || status.state === "not_set_up") return {};
  const next: InboxEpisodes = { ...prev };
  if (status.state === "signin_expired" || status.state === "error") {
    next[status.state] ??= status.checkedAt;
    return next;
  }
  delete next.signin_expired;
  delete next.error;
  if (status.waiting === 0) delete next.waiting;
  else if (!next.waiting && !status.stoppedEarly) next.waiting = status.checkedAt;
  return next;
}
