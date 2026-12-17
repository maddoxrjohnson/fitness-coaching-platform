import { and, eq, sql } from "drizzle-orm";
import { auditLog, coachSettings } from "../../db/schema";
import type { Db } from "../../db/types";
import type { SealedToken } from "./token-crypto";

/**
 * The server's Google settings in coach_settings (coach-only; the public site's role has no grant on it):
 * - `google_oauth`: the connected account's address, the scopes it granted, when, and its sealed refresh token.
 * - `google_files`: the ids a local copy keeps as files in the Google config directory, imported once by
 *   scripts/import-google-settings.ts.
 * Audit rows never hold an address, id or token.
 */

export const OAUTH_KEY = "google_oauth";
export const FILES_KEY = "google_files";

/**
 * `permissionId` is the account's stable Drive id: an account is "the same one" by it, so a renamed address still
 * matches (and the stored address is updated), while another account never does.
 */
export type GoogleOAuthRow = { v: 1; email: string; permissionId: string; scopes: string[]; connectedAt: string; token: SealedToken };

/** The connection as Settings shows it; the token stays out. */
export type GoogleConnection = { email: string; connectedAt: string; scopes: string[] };

type OAuthRow = { value: Record<string, unknown>; raw: unknown };

async function oauthRow(db: Db): Promise<OAuthRow | null> {
  const [row] = await db.select({ value: coachSettings.value }).from(coachSettings).where(eq(coachSettings.key, OAUTH_KEY));
  if (!row) return null;
  return { value: typeof row.value === "object" && row.value !== null ? (row.value as Record<string, unknown>) : {}, raw: row.value };
}

/**
 * The stored connection, null when there is none, or "malformed" when a row exists but lacks its address or account
 * id: Settings then offers Disconnect, since such a row refuses every connect as another account.
 */
export async function getGoogleConnection(db: Db): Promise<GoogleConnection | "malformed" | null> {
  const row = await oauthRow(db);
  if (!row) return null;
  const v = row.value;
  if (typeof v.email !== "string" || !v.email || typeof v.permissionId !== "string" || !v.permissionId) return "malformed";
  return {
    email: v.email,
    connectedAt: typeof v.connectedAt === "string" ? v.connectedAt : "",
    scopes: Array.isArray(v.scopes) ? v.scopes.filter((s): s is string => typeof s === "string") : [],
  };
}

/** The sealed refresh token, or null when Google is not connected. */
export async function storedToken(db: Db): Promise<unknown> {
  return (await oauthRow(db))?.value.token ?? null;
}

/**
 * Saves a connection in one statement, so two first connects racing cannot both win: a new row, or a replacement only
 * when the stored account is the same one (same permissionId). "wrong_account" (nothing changed) when another account
 * is connected.
 */
export async function saveGoogleConnection(db: Db, value: GoogleOAuthRow, now: Date): Promise<"stored" | "wrong_account"> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .insert(coachSettings)
      .values({ key: OAUTH_KEY, value, updatedAt: now })
      .onConflictDoUpdate({
        target: coachSettings.key,
        set: { value, updatedAt: now },
        setWhere: sql`${coachSettings.value}->>'permissionId' = ${value.permissionId}`,
      })
      // xmax is 0 only on a freshly inserted row.
      .returning({ first: sql<boolean>`(xmax = 0)` });
    if (rows.length === 0) return "wrong_account";
    await tx.insert(auditLog).values({ at: now, action: "settings.google_connect", entity: "site", meta: { first: rows[0].first === true } });
    return "stored";
  });
}

/**
 * Removes the stored connection, whatever its shape, and returns its sealed token for revoking; "none" when there was
 * none. Deleted only if the row is unchanged since it was read, so a connect saved in between is kept ("changed").
 */
export async function deleteGoogleConnection(db: Db, now: Date): Promise<{ token: unknown } | "none" | "changed"> {
  return db.transaction(async (tx) => {
    const row = await oauthRow(tx);
    if (!row) return "none";
    const gone = await tx
      .delete(coachSettings)
      .where(and(eq(coachSettings.key, OAUTH_KEY), sql`${coachSettings.value} = ${JSON.stringify(row.raw)}::jsonb`))
      .returning({ key: coachSettings.key });
    if (gone.length === 0) return "changed";
    await tx.insert(auditLog).values({ at: now, action: "settings.google_disconnect", entity: "site", meta: {} });
    return { token: row.value.token ?? null };
  });
}

/** The ids, with the same meanings as the local files (in brackets). */
export type GoogleFiles = {
  /** The master template (template-id). */
  templateId?: string;
  /** The private prepared template drafts are copied from (prepared-template-id). */
  preparedTemplateId?: string;
  /** The working test sheet (test-sheet-id). */
  testSheetId?: string;
  /** The Drive "Check-in inbox" folder (checkin-inbox-folder-id). */
  inboxFolderId?: string;
  /** Its "Done" folder (checkin-done-folder-id). */
  doneFolderId?: string;
  /** The service account that may also see the private folders (sa.json's client_email). */
  serviceAccountEmail?: string;
};

export const GOOGLE_FILE_FIELDS = ["templateId", "preparedTemplateId", "testSheetId", "inboxFolderId", "doneFolderId", "serviceAccountEmail"] as const;

/** Keeps only the known fields that hold non-empty text (trimmed). */
export function cleanGoogleFiles(value: unknown): GoogleFiles {
  const out: GoogleFiles = {};
  if (typeof value !== "object" || value === null) return out;
  for (const f of GOOGLE_FILE_FIELDS) {
    const v = (value as Record<string, unknown>)[f];
    if (typeof v === "string" && v.trim()) out[f] = v.trim();
  }
  return out;
}

export async function getGoogleFiles(db: Db): Promise<GoogleFiles> {
  const [row] = await db.select({ value: coachSettings.value }).from(coachSettings).where(eq(coachSettings.key, FILES_KEY));
  return cleanGoogleFiles(row?.value);
}
