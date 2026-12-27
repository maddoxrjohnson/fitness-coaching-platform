/**
 * A look at each client's live Google sheet about once a day (coach-pass.ts), for the coach alerts: is it in the Drive
 * trash, open to more people than its client, or no longer there. One GET per sheet; nothing here changes a file or
 * its sharing. What was found is kept in coach_settings (coach-only; the public site's role has no grant on it) as
 * client ids, kinds and times: never an account, a name or a file id.
 */
import { and, eq, inArray, isNotNull, ne } from "drizzle-orm";
import { clients, coachSettings } from "../../db/schema";
import type { Db } from "../../db/types";
import { isUuid } from "../../db/uuid";
import { errorFields } from "../log/error-fields";
import type { GoogleApi } from "./google-api-type";
import { GoogleTokenExpired, googleStatus } from "./google-api";

const DRIVE = "https://www.googleapis.com/drive/v3/files";
const LOOKS_KEY = "sheet_looks";
const DAY_MS = 86_400_000;

/**
 * What can be wrong with a sheet. `refused`: Drive answered that the file is not there or not ours to open. The rest
 * of the sharing kinds say how it is shared beyond one person: with `anyone` who has the link, a whole `domain`, a
 * `group`, or several `people`.
 */
const SHEET_PROBLEMS = ["trashed", "refused", "anyone", "domain", "group", "people"] as const;
export type SheetProblem = (typeof SHEET_PROBLEMS)[number];

type SheetLook = {
  /** ISO time of the last look Drive answered; the next one is due a day later, or at the next pass after a refusal. */
  lookedAt: string;
  /** ISO time of the last look that found the sheet outside the trash; null when none has. */
  keptAt: string | null;
  /** The problems going on now, each with the ISO time of the look that first saw it. */
  problems: Partial<Record<SheetProblem, string>>;
};
type SheetLooks = Record<string, SheetLook>;

const isoOrNull = (v: unknown): string | null => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? v : null);
const objectOf = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {});

/** Reads the saved looks defensively: a malformed entry is dropped, so its sheet is simply looked at again. */
async function getSheetLooks(db: Db): Promise<SheetLooks> {
  const [row] = await db.select({ value: coachSettings.value }).from(coachSettings).where(eq(coachSettings.key, LOOKS_KEY));
  const looks: SheetLooks = {};
  for (const [id, raw] of Object.entries(objectOf(row?.value))) {
    const v = objectOf(raw);
    const lookedAt = isoOrNull(v.lookedAt);
    if (!isUuid(id) || !lookedAt) continue;
    const saved = objectOf(v.problems);
    const problems: SheetLook["problems"] = {};
    for (const kind of SHEET_PROBLEMS) {
      const since = isoOrNull(saved[kind]);
      if (since) problems[kind] = since;
    }
    looks[id] = { lookedAt, keptAt: isoOrNull(v.keptAt), problems };
  }
  return looks;
}

type DrivePermission = { type?: string; role?: string; emailAddress?: string; deleted?: boolean };
type DriveAnswer = { trashed?: unknown; permissions?: DrivePermission[] };

const FIELDS = "trashed,permissions(type,role,emailAddress,deleted)";

/** How a sheet is shared beyond its owner, the app's own service account and one person. */
function sharedTooWidely(permissions: readonly DrivePermission[], allowedEmails: readonly string[]): SheetProblem[] {
  const allowed = new Set(allowedEmails.map((e) => e.toLowerCase()));
  const others = permissions.filter((p) => p.role !== "owner" && !p.deleted && !(p.type === "user" && allowed.has((p.emailAddress ?? "").toLowerCase())));
  const kinds = (["anyone", "domain", "group"] as const).filter((kind) => others.some((p) => p.type === kind));
  return others.filter((p) => p.type === "user").length > 1 ? [...kinds, "people"] : kinds;
}

/** The look after `found`: each problem keeps the time it was first seen while it lasts, and one that is over is dropped. */
function nextLook(prev: SheetLook | undefined, found: readonly SheetProblem[], keptAt: string | null, at: string): SheetLook {
  return { lookedAt: at, keptAt, problems: Object.fromEntries(found.map((kind) => [kind, prev?.problems[kind] ?? at])) };
}

/** What Drive says about one sheet now. Throws when it gives no answer (an expired sign-in, or anything but a refusal). */
async function lookAt(api: GoogleApi, fileId: string, prev: SheetLook | undefined, allowedEmails: readonly string[], at: string): Promise<SheetLook> {
  let file: DriveAnswer;
  try {
    file = objectOf(await api("GET", `${DRIVE}/${fileId}?supportsAllDrives=true&fields=${encodeURIComponent(FIELDS)}`));
  } catch (e) {
    const status = e instanceof GoogleTokenExpired ? undefined : googleStatus(e);
    if (status !== "403" && status !== "404") throw e;
    // A refusal says nothing about the trash or the sharing, so what was known of them stays. It may also be Drive's rate
    // limit, a 403 as well, so the next pass asks again (`isDue`).
    const known = SHEET_PROBLEMS.filter((kind) => prev?.problems[kind]);
    return nextLook(prev, [...known, "refused"], prev?.keptAt ?? null, at);
  }
  if (typeof file.trashed !== "boolean") throw new Error("Drive did not say whether the sheet is in the trash");
  // Drive lists the permissions only to an account that can share the file; without them the sharing found before stays.
  const shared = Array.isArray(file.permissions)
    ? sharedTooWidely(file.permissions, allowedEmails)
    : (["anyone", "domain", "group", "people"] as const).filter((kind) => prev?.problems[kind]);
  return nextLook(prev, file.trashed ? ["trashed", ...shared] : shared, file.trashed ? (prev?.keptAt ?? null) : at, at);
}

/** Due a day after the last answer, and at every pass while Drive refuses the sheet, so one brief refusal is soon forgotten. */
function isDue(look: SheetLook | undefined, now: Date): boolean {
  if (!look || look.problems.refused) return true;
  const age = now.getTime() - Date.parse(look.lookedAt);
  return age >= DAY_MS || age < 0;
}

/** `refused` counts the sheets Drive would not open; `failed` those it gave no answer about, looked at again next pass. */
export type SheetLookPass = { looked: number; refused: number; failed: number; notTried: number; signInExpired: boolean };

/**
 * Looks at every sheet that is due (`isDue`), one at a time, signing in only when there is one. Clients at Archived are
 * left out, and what was kept about them, or about a client since deleted, is dropped. One sheet's failure never stops
 * the others; an expired sign-in, a call that timed out (Drive hanging would use up the time the alerts need) or
 * `shouldStop` ends the pass, and the rest wait for the next one. Runs under the inbox lease, so no other pass writes
 * the looks meanwhile. Returns counts only.
 */
export async function lookAtSheets(
  db: Db,
  connect: () => Promise<GoogleApi>,
  { allowedEmails, clock = () => new Date(), shouldStop = () => false }: { allowedEmails: readonly string[]; clock?: () => Date; shouldStop?: () => boolean },
): Promise<SheetLookPass> {
  const saved = await getSheetLooks(db);
  const rows = await db
    .select({ id: clients.id, fileId: clients.sheetFileId })
    .from(clients)
    .where(and(isNotNull(clients.sheetFileId), ne(clients.status, "archived")))
    .orderBy(clients.id);
  const looks: SheetLooks = Object.fromEntries(rows.flatMap(({ id }) => (saved[id] ? [[id, saved[id]]] : [])));
  const due = rows.filter(({ id }) => isDue(looks[id], clock()));
  const pass: SheetLookPass = { looked: 0, refused: 0, failed: 0, notTried: 0, signInExpired: false };
  let api: GoogleApi | null = null;
  let timedOut = false;
  for (const [i, { id, fileId }] of due.entries()) {
    if (pass.signInExpired || timedOut || shouldStop()) {
      pass.notTried = due.length - i;
      break;
    }
    const at = clock().toISOString();
    try {
      looks[id] = await lookAt((api ??= await connect()), fileId!, looks[id], allowedEmails, at);
      if (looks[id].problems.refused) pass.refused++;
      else pass.looked++;
    } catch (e) {
      if (e instanceof GoogleTokenExpired) pass.signInExpired = true;
      else {
        timedOut = e instanceof Error && e.name === "TimeoutError"; // the call's own limit (callSignal, google-api.ts)
        const status = googleStatus(e);
        console.error("sheet not looked at in Google", { ...errorFields(e), ...(status && { status }) });
      }
      pass.failed++;
    }
  }
  if (pass.looked + pass.refused > 0 || Object.keys(looks).length !== Object.keys(saved).length) {
    const updatedAt = clock();
    await db.insert(coachSettings).values({ key: LOOKS_KEY, value: looks, updatedAt }).onConflictDoUpdate({ target: coachSettings.key, set: { value: looks, updatedAt } });
  }
  return pass;
}

/**
 * Google deletes a file for good 30 days after it went in the trash, and tells when that was only for shared drives. So
 * the days run from the last look that found the sheet outside it, which is never later; one day less keeps the date
 * right whatever the reader's time zone.
 */
const RESTORE_WITHIN_DAYS = 29;

export type SheetFinding = {
  clientId: string;
  name: string;
  problem: SheetProblem;
  since: string;
  /** For a sheet in the trash: the day (YYYY-MM-DD) to restore it before; null when no look ever saw it outside, or that day has come. */
  restoreBefore: string | null;
};

/**
 * The problems to tell the coach about, for clients who are still here and not at Archived. A refusal counts only once
 * every look Drive answered for a day has met it, so a bad hour at Google is not news. `lasting` is every problem going on, told
 * or not, by client, kind and the time first seen, so that what is kept about it (its sent key) can stay.
 */
export async function sheetFindings(db: Db, now: Date): Promise<{ findings: SheetFinding[]; lasting: Pick<SheetFinding, "clientId" | "problem" | "since">[] }> {
  const looks = await getSheetLooks(db);
  const lasting = Object.entries(looks).flatMap(([clientId, look]) => SHEET_PROBLEMS.flatMap((problem) => (look.problems[problem] ? [{ clientId, problem, since: look.problems[problem] }] : [])));
  if (lasting.length === 0) return { findings: [], lasting };
  const rows = await db
    .select({ id: clients.id, name: clients.displayName })
    .from(clients)
    .where(and(inArray(clients.id, [...new Set(lasting.map((l) => l.clientId))]), isNotNull(clients.sheetFileId), ne(clients.status, "archived")));
  const names = new Map(rows.map((r) => [r.id, r.name]));
  const findings = lasting.flatMap((l) => {
    const name = names.get(l.clientId);
    const { lookedAt, keptAt } = looks[l.clientId];
    if (name === undefined || (l.problem === "refused" && Date.parse(lookedAt) - Date.parse(l.since) < DAY_MS)) return [];
    const day = l.problem === "trashed" && keptAt ? new Date(Date.parse(keptAt) + RESTORE_WITHIN_DAYS * DAY_MS).toISOString().slice(0, 10) : null;
    return [{ ...l, name, restoreBefore: day && day > now.toISOString().slice(0, 10) ? day : null }];
  });
  return { findings, lasting };
}
