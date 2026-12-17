/**
 * Reads the check-in settings forms into the raw shapes their validators take. Pure; the validators
 * (`validateScheduleRule`, `validateImportSettings`, `validateTemplate`) stay the only judges of what is allowed.
 */

import { stripDirectionMarks } from "./export-parse";

type FormLike = { get(name: string): FormDataEntryValue | null; getAll(name: string): FormDataEntryValue[] };

const text = (v: FormDataEntryValue | null | undefined) => (typeof v === "string" ? v : "");

/**
 * A photo gap typed as minutes ("180") or hours ("3h", "2.5 h", "2h 30m", "2:30"), as whole minutes in a string.
 * Anything else comes back as typed, so the validator rejects it.
 */
export function parsePhotoGap(raw: string): string {
  const s = raw.trim().toLowerCase();
  const hm = /^(\d+(?:\.\d+)?)\s*h(?:ours?|rs?)?(?:\s*(\d+)\s*m(?:in(?:utes?)?)?)?$/.exec(s);
  if (hm) return String(Math.round(Number(hm[1]) * 60) + Number(hm[2] ?? 0));
  const colon = /^(\d+):([0-5]\d)$/.exec(s);
  if (colon) return String(Number(colon[1]) * 60 + Number(colon[2]));
  const m = /^(\d+)\s*m(?:in(?:utes?)?)?$/.exec(s);
  if (m) return m[1];
  return raw.trim();
}

export function parseScheduleForm(form: FormLike) {
  return {
    effectiveFrom: text(form.get("effectiveFrom")),
    days: form.getAll("days").map((d) => text(d)),
    mainWeekday: text(form.get("mainWeekday")),
    perDay: text(form.get("perDay")),
    photoGapMinutes: parsePhotoGap(text(form.get("photoGap"))),
    deadlineHour: text(form.get("deadlineHour")),
    weekBoundary: text(form.get("weekBoundary")),
  };
}

/** The template editor's form. Its questions come as JSON; unreadable JSON reads as no questions, which the validator refuses. */
export function parseTemplateForm(form: FormLike) {
  let fields: unknown = [];
  try {
    fields = JSON.parse(text(form.get("fields")));
  } catch {}
  const base = text(form.get("baseVersion"));
  return { templateId: text(form.get("templateId")) || null, baseVersion: base === "" ? null : Number(base), name: text(form.get("name")), fields };
}

/** A WhatsApp name as typed, cleaned the way the importer reads senders; "" means none. */
export function cleanWhatsappName(raw: unknown): string {
  const s = typeof raw === "string" ? raw : "";
  return stripDirectionMarks(s).normalize("NFKC").replace(/\s+/g, " ").trim();
}

/** The coach's names are typed one per line, cleaned like a client's; blank lines are dropped. */
export function parseImportSettingsForm(form: FormLike) {
  return {
    phoneTimeZone: text(form.get("phoneTimeZone")),
    dateOrder: text(form.get("dateOrder")),
    coachNames: text(form.get("coachNames"))
      .split(/\r?\n/)
      .map(cleanWhatsappName)
      .filter((n) => n !== ""),
  };
}
