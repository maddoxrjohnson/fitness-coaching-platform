/** Checks a questionnaire template before it is saved (`questionnaire-store.ts`). Reading a message with one is `questionnaire.ts`. */
import { type QuestionField, questionKey } from "./questionnaire";

const MAX_NAME = 80;
const MAX_FIELDS = 40;
const MAX_QUESTION = 200;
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
