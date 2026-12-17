import { eq } from "drizzle-orm";
import { auditLog, coachSettings } from "../../db/schema";
import type { Db } from "../../db/types";
import { STANDARD_TEXT_FIELDS, setText, textAt } from "./standard-texts";
import { MASTER_STANDARD_TEXTS } from "./standard-texts-master";
import { EXPECTATION_COUNT, NOTE_LINE_COUNT, type StandardTextsContent } from "./types";
import { validateStandardTextsContent } from "./validate";
import { errorFields } from "../log/error-fields";

const KEY = "standard_texts";

const copy = (c: StandardTextsContent): StandardTextsContent => structuredClone(c);

const strings = (v: unknown, n: number) => Array.isArray(v) && v.length === n && v.every((x) => typeof x === "string");

/**
 * Whether a posted value has every box of the standard texts, each as text (the values are judged later, by
 * validation). The Settings form always posts them all; a partial post would validate and blank every box it leaves out.
 */
export function hasStandardTextsShape(v: unknown): boolean {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
  const r = v as Record<string, unknown>;
  const t = r.trackerNotes as Record<string, unknown> | null | undefined;
  return (
    strings(r.expectations, EXPECTATION_COUNT) &&
    strings(r.noteLines, NOTE_LINE_COUNT) &&
    typeof r.disclaimer === "string" &&
    typeof r.overview === "string" &&
    t !== null &&
    typeof t === "object" &&
    !Array.isArray(t) &&
    typeof t.log === "string" &&
    typeof t.meals === "string" &&
    typeof t.activity === "string"
  );
}

/** What a stored row holds at a field path (as `fields` names it), whatever its shape; undefined when nothing is there. */
function rawAt(value: unknown, path: string): unknown {
  let v: unknown = value;
  for (const k of path.split(".")) v = v !== null && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined;
  return v;
}

/**
 * The standard texts new plans start from: the saved defaults, or the blank master's text until any are saved. A
 * saved row is read leniently, so a field added later, or one that no longer passes validation (say a cap that got
 * tighter), reads as blank while every other field keeps its saved text; the page never fails on it.
 */
export async function getStandardTextDefaults(db: Db): Promise<StandardTextsContent> {
  const [row] = await db.select().from(coachSettings).where(eq(coachSettings.key, KEY));
  if (!row) return copy(MASTER_STANDARD_TEXTS);
  const { content, errors } = validateStandardTextsContent(row.value);
  for (const f of STANDARD_TEXT_FIELDS) if (errors[f] !== undefined) setText(content, f, "");
  return content;
}

/**
 * Validates and saves the defaults. Existing clients' plans are never touched. The audit row names only the field
 * paths that changed, never their text; a save that changes nothing writes nothing. A database failure comes back as
 * a message, so the form keeps what was typed.
 */
export async function setStandardTextDefaults(
  db: Db,
  input: unknown,
  now: Date,
): Promise<{ ok: true; changed: boolean } | { ok: false; errors: Record<string, string>; message?: string }> {
  const { content: value, errors } = validateStandardTextsContent(input);
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  try {
    const changed = await saveDefaults(db, value, now);
    return { ok: true, changed };
  } catch (err) {
    // Driver errors can quote the query parameters, which hold the texts, so only the error's name and code are logged.
    console.error("standard texts save failed", errorFields(err));
    return { ok: false, errors: {}, message: "Could not save the standard texts. Nothing was saved; try again." };
  }
}

async function saveDefaults(db: Db, value: StandardTextsContent, now: Date): Promise<boolean> {
  return db.transaction(async (tx) => {
    // Compared with what the row really holds, not its lenient read, so a stored field that read as blank (missing,
    // the wrong shape or no longer valid) is listed when this save overwrites it.
    const [row] = await tx.select().from(coachSettings).where(eq(coachSettings.key, KEY));
    const before = (path: string) => (row ? rawAt(row.value, path) : rawAt(MASTER_STANDARD_TEXTS, path));
    const changed = STANDARD_TEXT_FIELDS.filter((f) => before(f) !== textAt(value, f));
    if (changed.length === 0) return false;
    await tx
      .insert(coachSettings)
      .values({ key: KEY, value, updatedAt: now })
      .onConflictDoUpdate({ target: coachSettings.key, set: { value, updatedAt: now } });
    await tx.insert(auditLog).values({ at: now, action: "settings.standard_texts", entity: "site", meta: { changed } });
    return true;
  });
}
