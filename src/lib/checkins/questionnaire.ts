/**
 * Questionnaire templates and the fixed, mechanical fill. A template is an ordered list of question lines, each with
 * a field type. A client's message is split at the template's question lines: an answer is the text after one
 * question line (same line and the lines below) up to the next question line. Nothing is interpreted or guessed. No
 * AI, ever: a missing, repeated, empty or invalid answer is flagged and the coach types it in. The original message is
 * kept by the caller as sent.
 *
 * Matching ignores case, spacing, punctuation, emoji, WhatsApp *bold* / _italic_ marks, direction marks and a
 * leading "1." / "2)" number, so a client who copies the template keeps matching even if they tidy it. A line is
 * a question line when it starts with the whole question; the longest question wins, so "Weight" and "Weight
 * change" can both exist. Word for word comes first: only when no question matches that way may a long question
 * match with one small typo (`matchLine`), so a template sent with a typo in it is still read mechanically.
 */

export type FieldType = "text" | "number" | "scale";

export type QuestionField = {
  /** Stable across template versions; answers and charts follow it. */
  key: string;
  /** The question line as the coach's template has it. */
  question: string;
  type: FieldType;
  /** An optional question is never flagged for being left out or left blank. */
  optional: boolean;
  /** number: optional bounds; scale: required whole-number bounds (e.g. 1 and 10). */
  min: number | null;
  max: number | null;
  /** number only: words allowed after the number, lower case (e.g. ["lb", "lbs"]). Empty: a bare number only. */
  units: string[];
};

export type FieldFlag = "missing" | "repeated" | "empty" | "invalid";

export type FilledField = {
  key: string;
  question: string;
  type: FieldType;
  /** The answer text as the client wrote it (trimmed), or null when the question line was not found. */
  raw: string | null;
  /** text: the raw text; number/scale: the parsed number; null when flagged or blank. */
  value: string | number | null;
  /** number: the unit word the client wrote after the number (lower case), or null for none. */
  unit: string | null;
  flag: FieldFlag | null;
};

export type FillResult = {
  fields: FilledField[];
  /** Text before the first question line (e.g. "Hi coach, here is my check-in"), trimmed. */
  preamble: string;
  /** How many of the template's questions were found at least once. */
  matched: number;
};

const IGN = "\\u200b-\\u200f\\u202a-\\u202e\\u2060-\\u2069\\ufeff";
const IGNORABLE = new RegExp(`[${IGN}]`, "u");
const WORD_CHAR = /[\p{L}\p{N}]/u;
/** Marks (accents, variation selectors, keycap enclosers) and apostrophes vanish instead of splitting words. */
const DROPPED = /[\p{M}'‘’ʼ`]/u;
/**
 * "1." "2)" "(3)" "Q4." "1️⃣" at the start of a line. A number followed only by a space is part of the question.
 * The spaces after "(" are matched only after a "(": an optional "(" followed by `\s*` would split one run of
 * spaces between two quantifiers, which is quadratic on a long blank line.
 */
const LEADING_NUMBER = new RegExp(
  `^[\\s${IGN}*_~]*(?:(?:\\(\\s*)?q?\\d{1,2}\\s*[.)]|\\d\\ufe0f?\\u20e3|\\u{1f51f})\\s*`,
  "iu",
);

type Normalized = { norm: string; ends: number[] };

/**
 * Lower-cased letters and digits with single spaces between runs. `ends[i]` is the index in the input just after
 * the character that produced the UTF-16 unit `norm[i]`, so a match in `norm` maps back to the original text.
 * Each code point is decomposed (NFKD) and its marks dropped, so a composed and a decomposed "é" read the same.
 */
function normalize(s: string): Normalized {
  const lead = LEADING_NUMBER.exec(s);
  const start = lead ? lead[0].length : 0;
  let norm = "";
  const ends: number[] = [];
  let i = start;
  for (const cp of s.slice(start)) {
    const after = i + cp.length;
    for (const ch of cp.normalize("NFKD").toLowerCase()) {
      if (WORD_CHAR.test(ch)) {
        norm += ch;
        for (let k = 0; k < ch.length; k++) ends.push(after);
      } else if (DROPPED.test(ch) || IGNORABLE.test(ch)) {
        continue;
      } else if (norm !== "" && !norm.endsWith(" ")) {
        norm += " ";
        ends.push(after);
      }
    }
    i = after;
  }
  if (norm.endsWith(" ")) {
    norm = norm.slice(0, -1);
    ends.pop();
  }
  return { norm, ends };
}

/** The matching form of a question line; empty when it has no letters or digits. Exported for template checks. */
export function questionKey(question: string): string {
  return normalize(question).norm;
}

/**
 * Separators between a question and an answer on the same line. Never part of an answer: a "." or "," before a
 * digit (".5"), a leading "..." ("...not much"), a dash before a digit ("-1.2"), "<" or ">", or an opening
 * *bold* mark.
 */
const ANSWER_LEAD = new RegExp(`^(?:[\\s\\p{M}${IGN}:?=|)\\]]|[-=]>|\\u2192|[*_~](?=\\s|$)|[.,](?![\\d.]))+`, "u");
/** A dash between question and answer ("Weight change - +0.4"), only before any other separator. */
const LEAD_DASH = new RegExp(`^[\\s${IGN}]*[-\\u2013\\u2014](?=\\s)`, "u");

/** Characters skipped when matching the template's own text after its last word (" ⚡️:", " (%):", "!"). */
const TAIL_SKIP = new RegExp(`[\\s\\p{M}${IGN}]`, "u");

const END_SPACE = new RegExp(`[\\s${IGN}]`, "u");

/**
 * `s` without the characters at either end that `drop` accepts. A loop, not `/^x+|x+$/g`: that regex rescans the
 * run from every position inside it, which is quadratic, and one long blank message stalled a whole inbox pass.
 * Every character it drops is a single UTF-16 unit.
 */
function trimWhere(s: string, drop: (ch: string) => boolean): string {
  let a = 0;
  let b = s.length;
  while (a < b && drop(s[a])) a++;
  while (b > a && drop(s[b - 1])) b--;
  return s.slice(a, b);
}

const cleanEnds = (s: string) => trimWhere(s, (ch) => END_SPACE.test(ch));

type Question = { field: number; key: string; words: string[]; tail: string[] };
type LineMatch = { field: number; rest: string };

/** Consumes the question's own trailing punctuation or emoji from the start of `rest`, as far as it matches. */
function skipTail(rest: string, tail: readonly string[]): string {
  let j = 0;
  let at = 0;
  for (const cp of rest) {
    if (j === tail.length) break;
    if (!TAIL_SKIP.test(cp)) {
      if (cp !== tail[j] || (/[-.,–—]/u.test(cp) && /^\d/u.test(rest.slice(at + cp.length)))) break;
      j++;
    }
    at += cp.length;
  }
  return j === 0 ? rest : rest.slice(at);
}

/** Typo tolerance needs a question this long, and both spellings of the word this long and made only of letters. */
const TYPO_MIN_WORDS = 5;
const TYPO_WORD = /^\p{L}{4,}$/u;

/** One letter added, removed or changed. Two identical words are not one edit apart. */
function oneEditApart(a: string, b: string): boolean {
  const [x, y] = [[...a], [...b]];
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  if (long.length - short.length > 1) return false;
  let i = 0;
  while (i < short.length && short[i] === long[i]) i++;
  if (i === long.length) return false;
  const skip = short.length === long.length ? 1 : 0;
  return short.slice(i + skip).join("") === long.slice(i + 1).join("");
}

/** The words of a line equal the question's except for exactly one word with a small typo. Numbers never differ. */
function oneTypo(words: readonly string[], question: readonly string[]): boolean {
  const differing = question.flatMap((w, i) => (w === words[i] ? [] : [[w, words[i]]]));
  if (differing.length !== 1) return false;
  const [want, got] = differing[0];
  return TYPO_WORD.test(want) && TYPO_WORD.test(got) && oneEditApart(want, got);
}

/** What is left of the line after a question whose last word ends at `end`, or null when a letter comes next. */
function answerAfter(line: string, end: number, tail: readonly string[]): string | null {
  // A closing *bold*, _italic_ or ~strike~ mark right after the question's words ("*Wins*: PR") is not answer.
  const after = line.slice(end).replace(/^[*_~]+/u, "");
  const next = [...after].find((c) => !TAIL_SKIP.test(c));
  if (next !== undefined && /\p{L}/u.test(next)) return null;
  let rest = skipTail(after, tail);
  const dash = LEAD_DASH.exec(rest);
  if (dash) rest = rest.slice(dash[0].length);
  return rest.replace(ANSWER_LEAD, "");
}

/**
 * A line is a question line when its words start with the whole question and what follows is not a letter: the
 * end of the line, punctuation, a digit or an emoji. "Diet was harder" is prose, not the "Diet" question. Failing
 * that, the same holds for a question of at least `TYPO_MIN_WORDS` words with one small typo (`oneTypo`); the most
 * words win as above, and two questions with as many words is no match, since nothing says which was meant.
 */
function matchLine(line: string, order: readonly Question[]): LineMatch | null {
  const { norm, ends } = normalize(line);
  for (const { field, key, tail } of order) {
    if (!norm.startsWith(key) || (norm.length !== key.length && norm[key.length] !== " ")) continue;
    const rest = answerAfter(line, ends[key.length - 1], tail);
    if (rest !== null) return { field, rest };
  }
  const words = norm.split(" ");
  const close = order.flatMap(({ field, words: question, tail }) => {
    if (question.length < TYPO_MIN_WORDS || question.length > words.length) return [];
    const start = words.slice(0, question.length);
    if (!oneTypo(start, question)) return [];
    const rest = answerAfter(line, ends[start.join(" ").length - 1], tail);
    return rest === null ? [] : [{ field, rest, size: question.length }];
  });
  const size = Math.max(0, ...close.map((c) => c.size));
  const longest = close.filter((c) => c.size === size);
  return longest.length === 1 ? { field: longest[0].field, rest: longest[0].rest } : null;
}

function matchOrder(fields: readonly QuestionField[]): Question[] {
  return fields
    .map((f, field) => {
      const { norm, ends } = normalize(f.question);
      const after = norm === "" ? f.question : f.question.slice(ends[ends.length - 1]);
      return { field, key: norm, words: norm.split(" "), tail: [...after].filter((c) => !TAIL_SKIP.test(c)) };
    })
    .filter((o) => o.key !== "")
    .sort((a, b) => b.key.length - a.key.length);
}

/**
 * A message longer than this is never read as a questionnaire: a real check-in is a few thousand characters at
 * most, and reading one this long costs time every inbox pass shares. The message itself is still kept as sent.
 */
export const MAX_MESSAGE_CHARS = 20_000;

/**
 * Splits a message at the template's question lines and checks each answer against its field type. A message over
 * `MAX_MESSAGE_CHARS` is not read: every question is left unfound, so the coach types the answers in.
 */
export function fillQuestionnaire(fields: readonly QuestionField[], text: string): FillResult {
  if (text.length > MAX_MESSAGE_CHARS) {
    const unread = fields.map((f): FilledField => ({
      key: f.key,
      question: f.question,
      type: f.type,
      raw: null,
      value: null,
      unit: null,
      flag: f.optional ? null : "missing",
    }));
    return { fields: unread, preamble: "", matched: 0 };
  }
  const order = matchOrder(fields);
  const lines = text.split(/\r\n|\r|\n/);
  const found: { field: number; parts: string[] }[][] = fields.map(() => []);
  const preamble: string[] = [];
  let current: { field: number; parts: string[] } | null = null;
  for (const line of lines) {
    const m = matchLine(line, order);
    if (m) {
      current = { field: m.field, parts: [m.rest] };
      found[m.field].push(current);
    } else if (current) current.parts.push(line);
    else preamble.push(line);
  }
  const out = fields.map((f, i): FilledField => {
    const hits = found[i];
    const base = { key: f.key, question: f.question, type: f.type };
    if (hits.length === 0) return { ...base, raw: null, value: null, unit: null, flag: f.optional ? null : "missing" };
    const raw = cleanEnds(hits[0].parts.join("\n"));
    if (hits.length > 1) return { ...base, raw, value: null, unit: null, flag: "repeated" };
    return { ...base, raw, ...parseAnswer(f, raw) };
  });
  return { fields: out, preamble: cleanEnds(preamble.join("\n")), matched: found.filter((h) => h.length > 0).length };
}

/** How many question lines a message needs to count as this template's questionnaire. */
export function questionnaireThreshold(questionCount: number): number {
  return questionCount <= 2 ? questionCount : Math.max(2, Math.ceil(questionCount / 2));
}

/** True when a message carries enough of the template's question lines to be its questionnaire. */
export function isQuestionnaire(fields: readonly QuestionField[], text: string): boolean {
  if (text.length > MAX_MESSAGE_CHARS) return false;
  const n = matchOrder(fields).length;
  if (n === 0 || text.trim() === "") return false;
  return fillQuestionnaire(fields, text).matched >= questionnaireThreshold(n);
}

/**
 * A plain number or strict thousands grouping ("10,000"); "182,4" and "0,500" are refused rather than guessed.
 * "1,250" reads as 1250 (a European 1.25 is caught only by the field's min/max).
 */
const NUMBER = /^[~≈]?\s*([+\-−]?(?:[1-9]\d{0,2}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*([\p{L}%]*)$/u;
/** A score, whole or decimal, optionally "/10" or "out of 10". */
const SCALE = /^(\d+(?:\.\d+)?)(?:\s*(?:\/|out of)\s*(\d+))?/iu;
/** After these the number is a measure, a range or another scale, not a score: "8 hours", "7 or 8", "4 of 5". */
const NOT_A_SCORE =
  /^(?:hours?|hrs?|h|minutes?|mins?|seconds?|secs?|days?|nights?|times?|weeks?|months?|years?|steps?|a\.?m\.?|p\.?m\.?|lbs?|pounds?|kgs?|kilos?|or|to|and|through|thru|of|out)(?![\p{L}\p{N}])/iu;

/**
 * True when what follows a score is a comment on it: on the same line, set off by a space or a bracket, starting
 * with a word or a bracket. Anything else, such as "10k steps", "7-8" or a next line, leaves the answer invalid.
 */
function isScoreComment(rest: string): boolean {
  const spaced = rest.replace(/^[ \t]+/, "");
  const after = spaced.replace(/^[.,:;!)\-\u2013\u2014]+/, "");
  const comment = after.replace(/^[ \t]+/, "");
  const setOff = comment.startsWith("(") || spaced.length < rest.length || comment.length < after.length;
  return setOff && /^[\p{L}(]/u.test(comment) && !/[\r\n]/.test(comment) && !NOT_A_SCORE.test(comment);
}

/**
 * Checks one answer against its field (also used for the coach's typed answers). Text is kept as written; a
 * number may carry one of the field's units; a scale is a number in range, decimals allowed, optionally "7/10" or
 * "7 out of 10" with the field's maximum. A scale may be followed by a comment, which stays in `raw` ("7 woke up a
 * lot"), unless the number is a measure or a range ("8 hours", "7 or 8"). Anything else is "invalid" and left for
 * the coach.
 */
export function parseAnswer(
  field: QuestionField,
  raw: string,
): { value: string | number | null; unit: string | null; flag: FieldFlag | null } {
  const trimmed = cleanEnds(raw);
  const bad = { value: null, unit: null, flag: "invalid" } as const;
  if (trimmed === "") return { value: null, unit: null, flag: field.optional ? null : "empty" };
  if (field.type === "text") return { value: trimmed, unit: null, flag: null };
  const bare = trimWhere(trimmed, (ch) => ch === "*" || ch === "_" || ch === "~")
    .trim()
    .replace(/[.!]$/, "")
    .trim();
  const inRange = (n: number) => (field.min === null || n >= field.min) && (field.max === null || n <= field.max);
  if (field.type === "number") {
    const m = NUMBER.exec(bare);
    if (!m) return bad;
    const unit = m[2].toLowerCase();
    if (unit !== "" && !field.units.includes(unit)) return bad;
    const n = Number(m[1].replace("−", "-").replaceAll(",", ""));
    return Number.isFinite(n) && inRange(n) ? { value: n, unit: unit || null, flag: null } : bad;
  }
  const m = SCALE.exec(bare);
  if (!m) return bad;
  const n = Number(m[1]);
  if (m[2] !== undefined && Number(m[2]) !== field.max) return bad;
  const rest = bare.slice(m[0].length);
  if (rest !== "" && !isScoreComment(rest)) return bad;
  return inRange(n) ? { value: n, unit: null, flag: null } : bad;
}

export const MAX_NAME = 80;
export const MAX_FIELDS = 40;
export const MAX_QUESTION = 200;
const MAX_UNITS = 5;
const SCALE_LIMIT = 100;
const KEY = /^[a-z0-9-]{1,40}$/;
const UNIT = /^[\p{L}%]{1,10}$/u;

function num(v: unknown): number | null | "bad" {
  if (v === null || v === undefined) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : "bad";
  if (typeof v !== "string") return "bad";
  if (v.trim() === "") return null;
  const n = Number(v.trim());
  return Number.isFinite(n) ? n : "bad";
}

export type TemplateInput = { name: string; fields: QuestionField[] };

/**
 * Checks a template from a form or JSON. Errors are keyed `name`, `fields`, or `fields.<i>.<part>`. A field
 * without a key is new and gets one from `newKey`; an existing key is kept so answers stay comparable.
 */
export function validateTemplate(
  raw: { name: unknown; fields: unknown },
  newKey: () => string = () => crypto.randomUUID(),
): { ok: true; value: TemplateInput } | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (name === "") errors.name = "Give the template a name";
  else if (name.length > MAX_NAME) errors.name = `Use at most ${MAX_NAME} characters`;

  const list = Array.isArray(raw.fields) ? raw.fields : [];
  if (list.length === 0) errors.fields = "Add at least one question";
  else if (list.length > MAX_FIELDS) errors.fields = `Use at most ${MAX_FIELDS} questions`;

  const keys = new Set<string>();
  const questions = new Set<string>();
  const fields: QuestionField[] = [];
  list.slice(0, MAX_FIELDS).forEach((item: unknown, i) => {
    const f = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    const err = (part: string, msg: string) => (errors[`fields.${i}.${part}`] = msg);

    const question = typeof f.question === "string" ? f.question.trim() : "";
    const qk = questionKey(question);
    if (question === "" || qk === "") err("question", "Write the question line");
    else if (/[\r\n\u2028\u2029]/u.test(question)) err("question", "Keep the question on one line");
    else if (question.length > MAX_QUESTION) err("question", `Use at most ${MAX_QUESTION} characters`);
    else if (questions.has(qk)) err("question", "Another question reads the same");
    questions.add(qk);

    let key = typeof f.key === "string" ? f.key.trim() : "";
    if (key === "") key = newKey();
    else if (!KEY.test(key)) err("key", "Bad field key");
    else if (keys.has(key)) err("key", "Two questions share a key");
    keys.add(key);

    const type = f.type;
    if (type !== "text" && type !== "number" && type !== "scale") {
      err("type", "Pick text, number or scale");
      return;
    }
    const optional = f.optional === true || f.optional === "on" || f.optional === "true";
    const lo = num(f.min);
    const hi = num(f.max);
    let units: string[] = [];
    if (type === "number") {
      const given = Array.isArray(f.units) ? f.units : typeof f.units === "string" ? f.units.split(/[\s,]+/) : [];
      units = [...new Set(given.map((u) => String(u).trim().toLowerCase()).filter((u) => u !== ""))];
      if (units.length > MAX_UNITS) err("units", `Use at most ${MAX_UNITS} units`);
      else if (!units.every((u) => UNIT.test(u))) err("units", "Units are single words, like lb or kg");
      if (lo === "bad") err("min", "Use a number");
      if (hi === "bad") err("max", "Use a number");
      if (typeof lo === "number" && typeof hi === "number" && lo > hi) err("max", "The highest value must not be below the lowest");
    } else if (type === "scale") {
      if (lo === null || lo === "bad" || !Number.isInteger(lo) || lo < 0 || lo > SCALE_LIMIT)
        err("min", `Use a whole number from 0 to ${SCALE_LIMIT}`);
      if (hi === null || hi === "bad" || !Number.isInteger(hi) || hi < 0 || hi > SCALE_LIMIT)
        err("max", `Use a whole number from 0 to ${SCALE_LIMIT}`);
      else if (typeof lo === "number" && lo >= hi) err("max", "The top of the scale must be above the bottom");
    }
    const bounds = type === "text" ? { min: null, max: null } : { min: typeof lo === "number" ? lo : null, max: typeof hi === "number" ? hi : null };
    fields.push({ key, question, type, optional, ...bounds, units });
  });

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { name, fields } };
}
