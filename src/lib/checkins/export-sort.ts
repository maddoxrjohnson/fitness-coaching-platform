/**
 * Sorting rules for a parsed chat export. Pure and
 * mechanical: it decides nothing about coaching. For one client it splits the client's photos into
 * - check-ins: photos sent on a due day (client-local calendar day, moved days count), split where the gap
 *   between two photos is longer than the schedule's photo gap; and
 * - the holding tray: photos on any other day, which count for nothing until the coach attaches them.
 * Questionnaires (recognised by the caller's template matcher) join the nearest check-in on the same day, or go
 * to the tray. A questionnaire sent as a photo's caption is first split off the photo (`splitCaptionQuestionnaires`),
 * so it is sorted the same way. Everything else in the chat is ignored. Anything uncertain is listed in `review`.
 *
 * Days before the client's first schedule rule are judged by that rule (`ruleOn`), so a first import backfills
 * past check-ins on those weekdays. The status engine never calls such days due or missed (`cycleStatus`), so
 * backfilled history adds check-ins without raising alarms.
 */
import type { ExportMessage, ParsedExport } from "./export-parse";
import { MAX_MESSAGE_CHARS } from "./questionnaire";
import {
  type ClientSchedule,
  type ScheduleException,
  isDueDate,
  localDate,
  ruleOn,
} from "./schedule";

export type SortedCheckin = {
  /** The first photo's fingerprint; stable across re-imports. */
  key: string;
  /** Client-local due date. */
  date: string;
  firstAt: Date;
  lastAt: Date;
  /** In the order sent. */
  photos: ExportMessage[];
  questionnaires: ExportMessage[];
};

export type TrayReason = "off_day" | "questionnaire_without_photos";
export type TrayItem = { message: ExportMessage; date: string; reason: TrayReason };

export type ReviewItem =
  | { kind: "client_not_found"; name: string; senders: string[] }
  | { kind: "unknown_sender"; name: string }
  | { kind: "no_schedule" }
  | { kind: "media_omitted"; count: number }
  | { kind: "long_messages"; count: number }
  | { kind: "doubtful_lines"; lines: number[] }
  | { kind: "uncertain_time"; line: number; wallTime: string; flag: "repeated_hour" | "skipped_hour" }
  | { kind: "tray"; count: number };

export type SortInput = {
  export: ParsedExport;
  /** The client's "WhatsApp name" as shown in the export. */
  clientName: string;
  /** Names the coach's own messages appear under; any other sender is flagged. */
  coachNames: readonly string[];
  schedule: ClientSchedule;
  exceptions: readonly ScheduleException[];
  /** Mechanical template match from the client's questionnaire template. No AI. */
  isQuestionnaire: (text: string) => boolean;
};

export type SortResult = {
  checkins: SortedCheckin[];
  tray: TrayItem[];
  review: ReviewItem[];
  lastMessageAt: Date | null;
  /**
   * How far this export may move the client's `export_covered_until` (with the export's creation time, never
   * backwards). Null when the export cannot prove a day had no photos: the client was not found, or media
   * that may be photos was left out of the export.
   */
  coveredUntil: Date | null;
};

/** Compare WhatsApp display names: Unicode-normalized, whitespace collapsed, case ignored. */
export function sameName(a: string, b: string): boolean {
  const norm = (s: string) => s.normalize("NFKC").replace(/\s+/g, " ").trim().toLocaleLowerCase("en");
  return norm(a) === norm(b);
}

/** Ends a caption questionnaire's fingerprint. Parser fingerprints are hex, so it can never match one. */
const CAPTION_SUFFIX = ":questionnaire";

/** The fingerprint of the export message a stored row came from: a caption questionnaire's is its photo's. */
export const sourceFingerprint = (fingerprint: string): string =>
  fingerprint.endsWith(CAPTION_SUFFIX) ? fingerprint.slice(0, -CAPTION_SUFFIX.length) : fingerprint;

/**
 * A client's photo whose caption is a questionnaire becomes two messages: the photo as it was, then a plain-text copy
 * of it for the sorter's questionnaire rule. Text edits reach the copy like any stored message, and its fingerprint
 * follows the photo's, so it is the same across re-imports. A copy in `stored` is always made, whatever the caption
 * says now: the sorter leaves it out unless it matches, and the importer needs it to update the stored row.
 */
export function splitCaptionQuestionnaires(
  parsed: ParsedExport,
  clientName: string,
  isQuestionnaire: (text: string) => boolean,
  stored: ReadonlySet<string> = new Set(),
): ParsedExport {
  const messages = parsed.messages.flatMap((m): ExportMessage[] => {
    if (m.attachment?.kind !== "photo" || m.sender === null || !sameName(m.sender, clientName)) return [m];
    const fingerprint = `${m.fingerprint}${CAPTION_SUFFIX}`;
    if (!stored.has(fingerprint) && (m.text.trim() === "" || !isQuestionnaire(m.text))) return [m];
    return [m, { ...m, attachment: null, mediaOmitted: null, fingerprint }];
  });
  return { ...parsed, messages };
}

export function sortExport(input: SortInput): SortResult {
  const { schedule, exceptions } = input;
  const parsed = input.export;
  const review: ReviewItem[] = [];
  const result: SortResult = { checkins: [], tray: [], review, lastMessageAt: parsed.lastMessageAt, coveredUntil: null };

  if (parsed.doubtfulLines.length > 0) review.push({ kind: "doubtful_lines", lines: [...parsed.doubtfulLines] });

  const clientSender = parsed.senders.find((s) => sameName(s, input.clientName));
  if (clientSender === undefined) {
    review.push({ kind: "client_not_found", name: input.clientName, senders: [...parsed.senders] });
    return result;
  }
  for (const s of parsed.senders) {
    if (s !== clientSender && !input.coachNames.some((c) => sameName(c, s))) {
      review.push({ kind: "unknown_sender", name: s });
    }
  }
  if (schedule.rules.length === 0) review.push({ kind: "no_schedule" });

  const fromClient = parsed.messages.filter((m) => m.sender === clientSender);
  // Android writes "<Media omitted>" for every kind, so "other" may be a photo too.
  const omitted = fromClient.filter((m) => m.mediaOmitted === "photo" || m.mediaOmitted === "other").length;
  if (omitted > 0) review.push({ kind: "media_omitted", count: omitted });
  else result.coveredUntil = parsed.lastMessageAt;
  // Too long to read as a questionnaire (see MAX_MESSAGE_CHARS), so the coach is told rather than it passing as chat.
  const long = fromClient.filter((m) => m.text.length > MAX_MESSAGE_CHARS).length;
  if (long > 0) review.push({ kind: "long_messages", count: long });

  const photos = fromClient.filter((m) => m.attachment?.kind === "photo");
  const questionnaires = fromClient.filter((m) => m.attachment === null && isQuestionnaireSafe(input, m.text));
  const dateOf = (m: ExportMessage) => localDate(m.at, schedule.timezone);

  // Check-ins: photos on due days, split by the photo gap of the rule in force that day.
  const byDate = new Map<string, SortedCheckin[]>();
  for (const p of [...photos].sort((a, b) => a.at.getTime() - b.at.getTime())) {
    const date = dateOf(p);
    if (!isDueDate(schedule, date, exceptions)) {
      result.tray.push({ message: p, date, reason: "off_day" });
      continue;
    }
    const gapMs = (ruleOn(schedule, date)?.photoGapMinutes ?? 180) * 60_000;
    const day = byDate.get(date) ?? [];
    const last = day[day.length - 1];
    if (last && p.at.getTime() - last.lastAt.getTime() <= gapMs) {
      last.photos.push(p);
      last.lastAt = p.at;
    } else {
      day.push({ key: p.fingerprint, date, firstAt: p.at, lastAt: p.at, photos: [p], questionnaires: [] });
      byDate.set(date, day);
    }
  }

  // Questionnaires join the nearest check-in that day.
  for (const q of questionnaires) {
    const date = dateOf(q);
    const day = isDueDate(schedule, date, exceptions) ? byDate.get(date) : undefined;
    if (!day) {
      result.tray.push({ message: q, date, reason: isDueDate(schedule, date, exceptions) ? "questionnaire_without_photos" : "off_day" });
      continue;
    }
    nearest(day, q.at).questionnaires.push(q);
  }

  result.checkins = [...byDate.values()].flat().sort((a, b) => a.firstAt.getTime() - b.firstAt.getTime());
  result.tray.sort((a, b) => a.message.at.getTime() - b.message.at.getTime());
  if (result.tray.length > 0) review.push({ kind: "tray", count: result.tray.length });

  // A doubtful time matters only on what was kept. A photo and the questionnaire in its caption share a line: one item.
  const listed = new Set<number>();
  const kept = [...result.checkins.flatMap((c) => [...c.photos, ...c.questionnaires]), ...result.tray.map((t) => t.message)];
  for (const m of kept.sort((a, b) => a.line - b.line)) {
    if ((m.timeFlag === "repeated_hour" || m.timeFlag === "skipped_hour") && !listed.has(m.line)) {
      listed.add(m.line);
      review.push({ kind: "uncertain_time", line: m.line, wallTime: m.wallTime, flag: m.timeFlag });
    }
  }
  return result;
}

function isQuestionnaireSafe(input: SortInput, text: string): boolean {
  return text.trim() !== "" && input.isQuestionnaire(text);
}

/** The check-in whose photo span is closest to `at` (ties go to the earlier one). */
function nearest(day: readonly SortedCheckin[], at: Date): SortedCheckin {
  const t = at.getTime();
  const distance = (c: SortedCheckin) =>
    t < c.firstAt.getTime() ? c.firstAt.getTime() - t : Math.max(0, t - c.lastAt.getTime());
  return day.reduce((best, c) => (distance(c) < distance(best) ? c : best));
}
