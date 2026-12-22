/**
 * Parser for WhatsApp chat exports (the `_chat.txt` / `WhatsApp Chat with X.txt` file inside the zip). Pure: it
 * reads text and returns messages with their original send instants. It never reads photos and never decides
 * what a message means; `export-sort.ts` does the sorting.
 *
 * Formats:
 * - iPhone:  `[11/2/26, 11:30:30 AM] Name: text`, attachments as `<attached: 00000012-PHOTO-...jpg>`
 * - Android: `11/2/26, 11:30 AM - Name: text`, attachments as `IMG-20261102-WA0001.jpg (file attached)`
 * Lines that do not start a message continue the previous one. WhatsApp's direction marks are removed, and
 * narrow or plain no-break spaces in the header count as spaces.
 *
 * Times in an export are wall-clock times in the exporting phone's time zone. Where the clocks go back, an hour
 * repeats; a time in it is resolved from message order when it can be, and flagged when it cannot.
 */
import { createHash } from "node:crypto";
import { utcOffsetMinutes } from "./schedule";

export type ExportFormat = "ios" | "android";
export type AttachmentKind = "photo" | "video" | "audio" | "sticker" | "document" | "other";

/**
 * - repeated_hour: the time falls in the hour that repeats when clocks go back, and message order does not say
 *   which pass it was; the earlier one is used
 * - skipped_hour: the time does not exist (clocks jumped over it); read as if the jump had not happened yet
 * - out_of_order: the message is earlier than the one before it
 */
export type TimeFlag = "repeated_hour" | "skipped_hour" | "out_of_order";

export type ExportMessage = {
  /** 1-based line of the message's first line in the file. */
  line: number;
  /** Phone-local wall time as written in the export, `YYYY-MM-DDTHH:MM:SS` (seconds 00 on Android). */
  wallTime: string;
  at: Date;
  timeFlag: TimeFlag | null;
  /** Null for Android system lines, which have no sender. */
  sender: string | null;
  /** The message text with the attachment marker and the edited marker removed. Lines joined with "\n". */
  text: string;
  attachment: { name: string; kind: AttachmentKind } | null;
  /** The export was made without media, so the file is not in the zip. */
  mediaOmitted: AttachmentKind | null;
  edited: boolean;
  /** Stable across overlapping exports of the same chat; see `fingerprintOf`. */
  fingerprint: string;
};

export type ParsedExport = {
  format: ExportFormat;
  messages: ExportMessage[];
  /** Distinct senders in order of first appearance. */
  senders: string[];
  /** Lines shaped like a message start but with an impossible date, kept as message text. Worth a look. */
  doubtfulLines: number[];
  /** The latest send instant in the export. */
  lastMessageAt: Date | null;
};

type ParseOptions = {
  /** IANA zone the exporting phone was set to. */
  phoneTimeZone: string;
  /** Order of the date parts: US phones write month first. */
  dateOrder?: "MDY" | "DMY";
};

export class ExportParseError extends Error {
  constructor(
    message: string,
    readonly line?: number,
  ) {
    super(line === undefined ? message : `${message} (line ${line})`);
    this.name = "ExportParseError";
  }
}

// Left-to-right/right-to-left marks, embeddings, overrides and isolates WhatsApp inserts; also a byte-order mark.
const DIRECTION_MARKS = /[\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;
const SP = "[ \\u00A0\\u202F]";
const DATE = String.raw`(\d{1,2})[/.](\d{1,2})[/.](\d{2}|\d{4}),?`;
const TIME = String.raw`(\d{1,2}):(\d{2})(?::(\d{2}))?(?:${SP}?([AaPp])\.?${SP}?[Mm]\.?)?`;
// Lines are split on "\n" only, so a line may hold U+2028 or U+2029, which `.` does not match and a /m `^` or `$` treats
// as a line end: the rest of a line is `[^\n]`, and a line's edges are lookarounds on "\n".
const IOS_HEADER = new RegExp(String.raw`^\[${DATE}${SP}${TIME}\]${SP}([^\n]*)$`);
const ANDROID_HEADER = new RegExp(String.raw`^${DATE}${SP}${TIME}${SP}-${SP}([^\n]*)$`);

const ANDROID_ATTACHED = /(?<![^\n])([^\n]+?\.[A-Za-z0-9]{2,5}) \(file attached\)(?![^\n])/;
const IOS_OMITTED = /^(image|video|audio|sticker|GIF|document) omitted$/;
const ANDROID_OMITTED = /^<Media omitted>$/;
const EDITED = "<This message was edited>";
const IOS_ATTACHED = "<attached: ";
const SPACE = /\s/;

/*
 * Limits on what one export may hold. Every line shaped like a header starts a message, and WhatsApp writes the lines
 * of a message as typed, so a client can forge any number of messages, senders and attachment lines; these keep a
 * crafted export from running the import pass past its time limit. A real export is far inside them: WhatsApp exports
 * at most 40,000 messages (10,000 with media), and one client's chat has the client, the coach and Android's
 * sender-less system lines. Past one, the export fails as a whole with a reason the coach sees.
 */
export const MAX_MESSAGES = 100_000;
export const MAX_SENDERS = 1_000;
/** Attachment lines of any kind; a WhatsApp export with media holds at most 10,000 messages. */
export const MAX_ATTACHMENTS = 10_000;

const KIND_BY_EXT: Record<string, AttachmentKind> = {
  jpg: "photo",
  jpeg: "photo",
  png: "photo",
  heic: "photo",
  heif: "photo",
  webp: "sticker",
  mp4: "video",
  mov: "video",
  "3gp": "video",
  gif: "video",
  opus: "audio",
  m4a: "audio",
  mp3: "audio",
  aac: "audio",
  pdf: "document",
  doc: "document",
  docx: "document",
  vcf: "document",
};

export function attachmentKind(name: string): AttachmentKind {
  const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  // iPhone names say what they are (`-PHOTO-`, `-STICKER-`), which beats the extension.
  if (/-PHOTO-/.test(name)) return "photo";
  if (/-STICKER-/.test(name)) return "sticker";
  return KIND_BY_EXT[ext] ?? "other";
}

/** iPhone attachment names start with a sequence number that is only meaningful within one export. */
export function attachmentKey(name: string, format: ExportFormat): string {
  return format === "ios" ? name.replace(/^\d{8}-/, "") : name;
}

const pad = (n: number) => String(n).padStart(2, "0");

type Header = { wallTime: string; wallMs: number; rest: string };

/** What every header of one export shares; a header-like line of another shape is message text. */
function headerShape(m: RegExpMatchArray): string {
  return `${m[3].length}|${m[6] !== undefined}|${m[7] !== undefined}`;
}

/** Null if the date or time does not exist under `dateOrder`. */
function readHeader(m: RegExpMatchArray, dateOrder: "MDY" | "DMY"): Header | null {
  const [a, b, y, h, min, s, ampm] = [m[1], m[2], m[3], m[4], m[5], m[6], m[7]];
  const month = Number(dateOrder === "MDY" ? a : b);
  const day = Number(dateOrder === "MDY" ? b : a);
  const year = y.length === 2 ? 2000 + Number(y) : Number(y);
  let hour = Number(h);
  const minute = Number(min);
  const second = s === undefined ? 0 : Number(s);
  if (ampm) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (ampm.toUpperCase() === "P" ? 12 : 0);
  }
  const wallMs = Date.UTC(year, month - 1, day, hour, minute, second);
  const check = new Date(wallMs);
  if (
    month < 1 ||
    month > 12 ||
    check.getUTCDate() !== day ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    return null;
  }
  const wallTime = `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${pad(second)}`;
  return { wallTime, wallMs, rest: m[8] };
}

/**
 * The instants at which the wall clock in `timeZone` reads `wallMs` (a wall time encoded as if it were UTC):
 * one normally, two in a repeated hour, none in a skipped one.
 */
export function wallTimeInstants(wallMs: number, timeZone: string): Date[] {
  const offsets = new Set([
    utcOffsetMinutes(new Date(wallMs - 86_400_000), timeZone),
    utcOffsetMinutes(new Date(wallMs + 86_400_000), timeZone),
    utcOffsetMinutes(new Date(wallMs), timeZone),
  ]);
  const found = new Set<number>();
  for (const o of offsets) {
    const t = wallMs - o * 60_000;
    if (utcOffsetMinutes(new Date(t), timeZone) === o) found.add(t);
  }
  return [...found].sort((x, y) => x - y).map((t) => new Date(t));
}

/** Candidate instants for one message; a skipped time gets one, read with the offset from before the jump. */
function candidatesFor(wallMs: number, timeZone: string): { cands: number[]; skipped: boolean } {
  const found = wallTimeInstants(wallMs, timeZone).map((d) => d.getTime());
  if (found.length > 0) return { cands: found, skipped: false };
  const before = utcOffsetMinutes(new Date(wallMs - 86_400_000), timeZone);
  return { cands: [wallMs - before * 60_000], skipped: true };
}

/**
 * Pick each message's instant. Messages are in send order, so a repeated-hour time is bounded by the message
 * before it (forward pass) and the one after it (backward pass); it is flagged only if both passes still fit.
 * A message earlier than the one before it is out of order; a repeated-hour time near such a message is flagged.
 */
function resolveInstants(walls: readonly number[], timeZone: string): { at: Date; flag: TimeFlag | null }[] {
  const all = walls.map((w) => candidatesFor(w, timeZone));
  const n = all.length;
  // lower[i]: earliest instant message i can have given those before it; upper[i]: latest given those after.
  const lower: number[] = new Array(n);
  const upper: number[] = new Array(n);
  let bound = -Infinity;
  for (let i = 0; i < n; i++) {
    const c = all[i].cands.find((t) => t >= bound);
    if (c !== undefined) bound = c;
    lower[i] = bound;
  }
  bound = Infinity;
  for (let i = n - 1; i >= 0; i--) {
    const c = [...all[i].cands].reverse().find((t) => t <= bound);
    if (c !== undefined) bound = c;
    upper[i] = bound;
  }
  return all.map(({ cands, skipped }, i) => {
    const lo = i > 0 ? lower[i - 1] : -Infinity;
    const hi = i < n - 1 ? upper[i + 1] : Infinity;
    const fits = cands.filter((t) => t >= lo && t <= hi);
    if (skipped) return { at: new Date(cands[0]), flag: "skipped_hour" };
    if (fits.length === 1) return { at: new Date(fits[0]), flag: null };
    if (fits.length > 1) return { at: new Date(fits[0]), flag: "repeated_hour" };
    // The bounds disagree (something nearby is out of order): fall back to the message before.
    const after = cands.find((t) => t >= lo);
    if (cands.length > 1) return { at: new Date(after ?? cands[cands.length - 1]), flag: "repeated_hour" };
    return { at: new Date(cands[0]), flag: after === undefined ? "out_of_order" : null };
  });
}

/** WhatsApp marks it adds; a client is not expected to type them. */
export function stripDirectionMarks(s: string): string {
  return s.replace(DIRECTION_MARKS, "");
}

type Draft = { line: number; header: Header; lines: string[] };

/** Parse a chat export's text. Throws `ExportParseError` if it is not a WhatsApp export. */
export function parseExport(raw: string, options: ParseOptions): ParsedExport {
  const dateOrder = options.dateOrder ?? "MDY";
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();

  let format: ExportFormat | null = null;
  let shape: string | null = null;
  const drafts: Draft[] = [];
  const doubtfulLines: number[] = [];
  const otherOrder = dateOrder === "MDY" ? "DMY" : "MDY";
  let allFitOtherOrder = true;
  lines.forEach((rawLine, i) => {
    const lineNo = i + 1;
    const line = stripDirectionMarks(rawLine);
    const m = format === "android" ? line.match(ANDROID_HEADER) : line.match(IOS_HEADER) ?? (format ? null : line.match(ANDROID_HEADER));
    if (m && (shape === null || headerShape(m) === shape)) {
      const header = readHeader(m, dateOrder);
      if (header) {
        format ??= IOS_HEADER.test(line) ? "ios" : "android";
        shape ??= headerShape(m);
        if (!readHeader(m, otherOrder)) allFitOtherOrder = false;
        if (drafts.length >= MAX_MESSAGES) {
          throw new ExportParseError(`The export has more than ${MAX_MESSAGES.toLocaleString("en-US")} messages, more than a WhatsApp chat export holds`);
        }
        drafts.push({ line: lineNo, header, lines: [] });
        return;
      }
      if (drafts.length === 0 || (allFitOtherOrder && readHeader(m, otherOrder))) {
        // Every header so far also reads the other way round: the date order setting is the likelier fault.
        throw new ExportParseError(`Bad date or time; is the date order (${dateOrder}) right for this phone?`, lineNo);
      }
      // A header-like line with an impossible date: probably pasted text. Kept as text, flagged.
      doubtfulLines.push(lineNo);
    }
    if (drafts.length === 0) {
      if (line.trim() === "") return;
      throw new ExportParseError("Not a WhatsApp chat export: text before the first message", lineNo);
    }
    drafts[drafts.length - 1].lines.push(line);
  });
  if (format === null || drafts.length === 0) throw new ExportParseError("Not a WhatsApp chat export: no messages");
  const fmt: ExportFormat = format;

  const instants = resolveInstants(
    drafts.map((d) => d.header.wallMs),
    options.phoneTimeZone,
  );
  const messages: ExportMessage[] = [];
  const seen = new Map<string, number>();
  // A Set keeps insertion order, so it lists senders in order of first appearance.
  const senders = new Set<string>();
  let attachments = 0;
  drafts.forEach((d, i) => {
    const { sender, body } = splitSender(d.header.rest, fmt);
    const content = readContent([body, ...d.lines].join("\n"), fmt);
    const { at, flag } = instants[i];
    if (sender !== null && !senders.has(sender)) {
      if (senders.size >= MAX_SENDERS) {
        throw new ExportParseError(`The export has more than ${MAX_SENDERS.toLocaleString("en-US")} senders, so it is not one client's chat`);
      }
      senders.add(sender);
    }
    if (content.attachment && ++attachments > MAX_ATTACHMENTS) {
      throw new ExportParseError(`The export has more than ${MAX_ATTACHMENTS.toLocaleString("en-US")} attachments, more than a WhatsApp chat export holds`);
    }

    const key = messageKey({ sender, at, ...content }, fmt);
    const n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    messages.push({
      line: d.line,
      wallTime: d.header.wallTime,
      at,
      timeFlag: flag,
      sender,
      ...content,
      fingerprint: fingerprintOf(key, n),
    });
  });
  return {
    format: fmt,
    messages,
    senders: [...senders],
    doubtfulLines,
    lastMessageAt: messages.reduce<Date | null>((a, m) => (a && a >= m.at ? a : m.at), null),
  };
}

/**
 * Lines the messages up with the fingerprints already stored for this chat (fingerprint -> stored text), allowing the
 * header times to be a second off: a WhatsApp update changed how export header times round, so a later export of the
 * same chat can read a second earlier (or later) than the one that was imported.
 *
 * The whole export is fingerprinted three ways, as written and with every time a second earlier and a second later,
 * each counting same-key messages over every message as `parseExport` does (so a burst's counts, small HD copies
 * included, come out as the import that stored them counted them). The reading that finds the most stored
 * fingerprints goes first, counting a message without an attachment only when its text is the stored one (ties keep
 * the order as written, earlier, later). All three readings, best first, then hand out stored rows, giving a message
 * without an attachment one only if the stored text is the same (a new text a second before a stored questionnaire
 * must not take the questionnaire's row; a photo is pinned by its file name); last, the best reading alone hands an
 * edited text its row, as an exact match always has. A stored fingerprint goes to one
 * message only. A message that matches takes that reading's instant; the rest keep their own, and one whose own
 * fingerprint another message took counts on to the next free one. With nothing shifted the result is what
 * `parseExport` gave. The wall time stays as the export wrote it.
 */
export function alignToStored(parsed: ParsedExport, stored: ReadonlyMap<string, string>): ParsedExport {
  if (stored.size === 0) return parsed;
  const { messages: ms, format } = parsed;
  const readings = [0, -1000, 1000].map((delta) => {
    const seen = new Map<string, number>();
    const keys = ms.map((m) => messageKey({ ...m, at: new Date(m.at.getTime() + delta) }, format));
    const counts = keys.map((k) => {
      const n = seen.get(k) ?? 0;
      seen.set(k, n + 1);
      return n;
    });
    const fps = keys.map((k, i) => fingerprintOf(k, counts[i]));
    const hits = fps.filter((f, i) => stored.has(f) && (ms[i].attachment !== null || stored.get(f) === ms[i].text)).length;
    return { delta, keys, counts, fps, hits };
  });
  const order = [...readings].sort((x, y) => y.hits - x.hits); // stable: ties keep own, earlier, later
  if (order[0].hits === 0) return parsed;

  const chosen: ({ fingerprint: string; delta: number } | null)[] = ms.map(() => null);
  const taken = new Set<string>();
  // Text-checked passes over every reading, best first; then one unchecked pass of the best reading, so an edited
  // text still reaches its row but never before a message whose text is the stored one.
  const passes = [...order.map((r) => ({ r, checked: true })), { r: order[0], checked: false }];
  for (const { r, checked } of passes) {
    ms.forEach((m, i) => {
      const fp = r.fps[i];
      if (chosen[i] || taken.has(fp) || !stored.has(fp)) return;
      if (checked && !m.attachment && stored.get(fp) !== m.text) return;
      chosen[i] = { fingerprint: fp, delta: r.delta };
      taken.add(fp);
    });
  }
  const own = readings[0];
  const clashing: number[] = [];
  ms.forEach((_, i) => {
    if (chosen[i]) return;
    if (taken.has(own.fps[i])) clashing.push(i);
    else {
      chosen[i] = { fingerprint: own.fps[i], delta: 0 };
      taken.add(own.fps[i]);
    }
  });
  // Same-key messages clash in count order and every count below the last one handed out is taken, so each key's search
  // goes on from there: many same-key clashes stay linear.
  const lastGiven = new Map<string, number>();
  for (const i of clashing) {
    const key = own.keys[i];
    let n = Math.max(own.counts[i] + 1, (lastGiven.get(key) ?? -1) + 1);
    while (taken.has(fingerprintOf(key, n))) n++;
    lastGiven.set(key, n);
    chosen[i] = { fingerprint: fingerprintOf(key, n), delta: 0 };
    taken.add(chosen[i]!.fingerprint);
  }

  const messages = ms.map((m, i) => {
    const c = chosen[i]!;
    return c.delta === 0 && c.fingerprint === m.fingerprint ? m : { ...m, at: new Date(m.at.getTime() + c.delta), fingerprint: c.fingerprint };
  });
  return { ...parsed, messages, lastMessageAt: messages.reduce<Date | null>((a, m) => (a && a >= m.at ? a : m.at), null) };
}

type KeyParts = Pick<ExportMessage, "sender" | "at" | "attachment" | "mediaOmitted">;

function messageKey(m: KeyParts, format: ExportFormat): string {
  return JSON.stringify([m.sender, m.at.toISOString(), m.attachment ? attachmentKey(m.attachment.name, format) : null, m.mediaOmitted]);
}

/**
 * sha256 over sender, send instant, attachment (without the iPhone sequence number), the omitted-media kind, and
 * how many messages with the same four came before it. The text is left out so a message the client edits
 * between exports keeps its fingerprint (the importer compares the text). The instant, not the wall time, so an
 * export made with the phone in another zone matches, provided the zone setting for that export is right.
 */
function fingerprintOf(key: string, n: number): string {
  return createHash("sha256").update(`${key}#${n}`).digest("hex");
}

function splitSender(rest: string, format: ExportFormat): { sender: string | null; body: string } {
  const i = rest.indexOf(": ");
  if (i <= 0) {
    // iPhone always names a sender; an Android line without one is a system line ("X joined", security notices).
    if (format === "ios" && rest.endsWith(":")) return { sender: rest.slice(0, -1).trim(), body: "" };
    return { sender: null, body: rest };
  }
  return { sender: rest.slice(0, i).trim(), body: rest.slice(i + 2) };
}

/*
 * The scans below are loops, not regexes such as `/\s*<This message was edited>$/` or `/\n\s*$/g`: those rescan a
 * run of spaces from every position inside it, which is quadratic, and one long blank message stalled a whole
 * inbox pass.
 */

/** Where `text` ends once a trailing edited marker and the spaces before it are cut; null without the marker. */
function editedCut(text: string): number | null {
  if (!text.endsWith(EDITED)) return null;
  let end = text.length - EDITED.length;
  while (end > 0 && SPACE.test(text[end - 1])) end--;
  return end;
}

/** The first `<attached: name>` (a name of one or more characters, no ">" or line break), as a regex match would. */
function iosAttached(text: string): { index: number; length: number; name: string } | null {
  let from = 0;
  for (;;) {
    const index = text.indexOf(IOS_ATTACHED, from);
    if (index < 0) return null;
    const start = index + IOS_ATTACHED.length;
    let end = start;
    while (end < text.length && text[end] !== ">" && text[end] !== "\n") end++;
    if (end < text.length && text[end] === ">" && end > start) {
      return { index, length: end + 1 - index, name: text.slice(start, end) };
    }
    // Every marker that starts before `end` stops at the same ">" or line break, so none of them can match.
    from = end > start ? end : start;
  }
}

/**
 * `text.replace(/^\s*\n|\n\s*$/g, "")`: drops leading spaces through their last line break, and trailing spaces
 * from their first line break.
 */
function trimBlankLines(text: string): string {
  let start = 0;
  let i = 0;
  while (i < text.length && SPACE.test(text[i])) {
    i++;
    if (text[i - 1] === "\n") start = i;
  }
  let end = text.length;
  let j = text.length;
  while (j > start && SPACE.test(text[j - 1])) {
    j--;
    if (text[j] === "\n") end = j;
  }
  return text.slice(start, end);
}

function readContent(
  fullText: string,
  format: ExportFormat,
): Pick<ExportMessage, "text" | "attachment" | "mediaOmitted" | "edited"> {
  let text = fullText;
  const cut = editedCut(text);
  const edited = cut !== null;
  if (cut !== null) text = text.slice(0, cut);

  let attachment: ExportMessage["attachment"] = null;
  let att: { index: number; length: number; name: string } | null = null;
  if (format === "ios") att = iosAttached(text);
  else {
    const m = text.match(ANDROID_ATTACHED);
    if (m) att = { index: m.index!, length: m[0].length, name: m[1] };
  }
  if (att) {
    const name = att.name.trim();
    attachment = { name, kind: attachmentKind(name) };
    text = trimBlankLines(text.slice(0, att.index) + text.slice(att.index + att.length));
    text = text.trim() === "" ? "" : text;
  }

  let mediaOmitted: AttachmentKind | null = null;
  const firstLine = text.split("\n", 1)[0].trim();
  const om = format === "ios" ? firstLine.match(IOS_OMITTED) : firstLine.match(ANDROID_OMITTED);
  if (!attachment && om) {
    const word = format === "ios" ? om[1].toLowerCase() : "other";
    mediaOmitted =
      word === "image" ? "photo" : word === "gif" ? "video" : (word as AttachmentKind);
    text = text.slice(text.indexOf(firstLine) + firstLine.length).replace(/^\s*\n/, "");
  }
  return { text, attachment, mediaOmitted, edited };
}
