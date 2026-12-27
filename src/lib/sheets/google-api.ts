import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Db } from "../../db/types";
import { type Env, googleStore, oauthClient } from "../google/env";
import { type GoogleFiles, cleanGoogleFiles, getGoogleFiles, storedToken } from "../google/store";
import { openToken, tokenKey } from "../google/token-crypto";
import type { GoogleApi } from "./google-api-type";

/**
 * Where the Google credentials and ids live: outside the repo, mode 600, one directory per machine. Files:
 * oauth-client.json (Desktop OAuth client), oauth-token.json (refresh token), prepared-template-id (the private
 * prepared template's Drive id) and, optionally, sa.json (the service account that may also see the private folder).
 */
export const googleConfigDir = (): string => process.env.GOOGLE_CONFIG_DIR ?? join(homedir(), ".config", "coach-platform");

/** Reads a config file; its text is never put in an error, since a parse error can quote part of a secret. */
function readJson(dir: string, name: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(readFileSync(join(dir, name), "utf8"));
    if (typeof value === "object" && value !== null) return value as Record<string, unknown>;
  } catch {
    // fall through to the one safe message
  }
  throw new Error(`${name} in the Google config directory is missing or not valid JSON.`);
}

/** Everything a draft needs from the Google settings; throws a message saying what is missing. */
export type GoogleSettings = { api: GoogleApi; preparedId: string; allowedEmails: string[] };

/**
 * Where Google access reads its settings: the disk (`dir`, default the Google config directory) or the database
 * (`db`; see `googleStore`). `env` defaults to process.env, `fetch` to the global one.
 */
export type GoogleSource = { db?: Db; dir?: string; env?: Env; fetch?: typeof fetch };

/** The database for db mode; a caller that did not pass one is a programming error, never a reason to read the disk. */
function dbFor(src: GoogleSource): Db {
  if (!src.db) throw new Error("Google settings are kept in the database here (GOOGLE_STORE=db or COACH_ONLY=1), but no database was passed.");
  return src.db;
}

const storeOf = (src: GoogleSource) => googleStore(src.env ?? process.env);

/** Turns the saved refresh token into a short-lived access token. */
export async function accessToken(src: GoogleSource = {}): Promise<string> {
  const env = src.env ?? process.env;
  const f = src.fetch ?? fetch;
  let tokenUri: string, clientId: string, clientSecret: string, refreshToken: string;
  const mode = storeOf(src);
  if (mode === "db") {
    const db = dbFor(src);
    ({ clientId, clientSecret } = oauthClient(env));
    const key = tokenKey(env);
    const box = await storedToken(db);
    if (box === null) throw new GoogleNotConnected();
    tokenUri = "https://oauth2.googleapis.com/token";
    refreshToken = openToken(box, key);
  } else {
    const dir = src.dir ?? googleConfigDir();
    const { installed } = readJson(dir, "oauth-client.json") as { installed?: { token_uri?: unknown; client_id?: unknown; client_secret?: unknown } };
    const { refresh_token } = readJson(dir, "oauth-token.json") as { refresh_token?: unknown };
    if (typeof installed?.token_uri !== "string" || typeof installed.client_id !== "string" || typeof installed.client_secret !== "string") throw new Error("oauth-client.json in the Google config directory is not a Desktop OAuth client file.");
    if (typeof refresh_token !== "string") throw new Error("oauth-token.json in the Google config directory has no refresh token.");
    ({ token_uri: tokenUri, client_id: clientId, client_secret: clientSecret } = installed as { token_uri: string; client_id: string; client_secret: string });
    refreshToken = refresh_token;
  }
  const res = await f(tokenUri, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: "refresh_token" }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    const { error } = (await res.json().catch(() => ({}))) as { error?: string };
    // While the OAuth app is in Testing, Google expires the refresh token after 7 days; a removed grant reads the same.
    if (error === "invalid_grant") throw new GoogleTokenExpired(mode);
    throw new Error(`Google token refresh failed: ${res.status}${error ? ` (${error})` : ""}`);
  }
  return ((await res.json()) as { access_token: string }).access_token;
}

export const RENEW_TOKEN_COMMAND = "uv run --with google-auth-oauthlib python -I ~/.config/coach-platform/consent.py";

/** The refresh token is no longer accepted. The message says how to renew it where this copy keeps it. */
export class GoogleTokenExpired extends Error {
  constructor(mode: "disk" | "db" = "disk", message?: string) {
    super(
      message ??
        (mode === "db"
          ? "The Google connection has expired or was removed. Reconnect Google on Settings."
          : `The Google sign-in has expired. Run \`${RENEW_TOKEN_COMMAND}\` in a normal terminal and sign in as the coaching account.`),
    );
  }
}

export const NOT_CONNECTED_MESSAGE = "Google is not connected yet. Connect Google on Settings.";

/** Db mode with no connection stored yet. */
export class GoogleNotConnected extends GoogleTokenExpired {
  constructor() {
    super("db", NOT_CONNECTED_MESSAGE);
  }
}

/** Long ids in a URL or error text are replaced so a failure message never carries a file id. */
export const redact = (text: string) => text.replace(/[A-Za-z0-9_-]{25,}/g, "<id>");

/** A failed database query as drizzle words it, "Failed query: ... params: ...", the query's values included. */
const isFailedQuery = (message: string) => message.startsWith("Failed query");

/** Any thrown value's text for a message to the coach, as `printableError` gives it. */
export const errorReason = (e: unknown): string => (e instanceof Error ? printableError(e) : "unknown error");

/** The HTTP status Google refused a call with (see `apiWithToken`), or undefined when the error is not a refusal. */
export const googleStatus = (e: unknown): string | undefined => (e instanceof Error ? / -> (\d{3})\b/.exec(e.message)?.[1] : undefined);

/**
 * What a sheet button says when its step throws: an expired connection's own message, any other with long ids replaced.
 * A failed database query is thrown on, for the action's wrapper (safeAction) to log by code and answer.
 */
export function googleFailure(e: unknown): string {
  if (e instanceof GoogleTokenExpired) return e.message;
  if (e instanceof Error && isFailedQuery(e.message)) throw e;
  return errorReason(e);
}

/**
 * An error's text for a script to print. A failed database query's message (drizzle's "Failed query: ... params: ...")
 * carries the query's parameters, which can be a client's name or a whole plan, so only the driver's error code is
 * shown for one. Anything else is the message with long ids replaced.
 */
export function printableError(e: unknown): string {
  const message = e instanceof Error ? e.message : String(e);
  if (!isFailedQuery(message)) return redact(message);
  const code = e instanceof Error ? (e.cause as { code?: unknown } | undefined)?.code : undefined;
  return `a database query failed${typeof code === "string" ? ` (${code})` : ""}; nothing more is shown, since the query holds private values. Check that the database DATABASE_URL names is reachable and migrated.`;
}

/** The longest a single Sheets or Drive API call may take in a server pass, so a stuck call fails instead of hanging it. */
const API_CALL_MS = 120_000;

/**
 * A timeout for one Google call: `capMs`, cut to the time left before `until` (the server pass's hard end) when there
 * is one, so a call never runs past the function's limit. At least 1 s, so a call made just before `until` still
 * fails cleanly rather than at once.
 */
export function callTimeoutMs(capMs: number, until?: Date, now: number = Date.now()): number {
  const left = until ? until.getTime() - now : Infinity;
  return Math.max(1_000, Math.min(capMs, left));
}

/**
 * The abort signal for one call: only when there is a deadline (a server pass). Without one (a local app, its runner
 * and scripts, Make draft) a call waits as long as Google takes: aborting a slow files.copy or batchUpdate on our
 * side does not stop it at Google, so a copy could be left behind with no id to delete it by.
 */
export const callSignal = (capMs: number, until?: Date): AbortSignal | undefined => (until ? AbortSignal.timeout(callTimeoutMs(capMs, until)) : undefined);

/** Options for the Google clients: `until`, a time no call may run past (the server pass's hard end). */
export type CallLimits = { until?: Date };

/** A `GoogleApi` that sends each call with `token`. */
export function apiWithToken(token: string, limits: CallLimits = {}): GoogleApi {
  return async (method, url, body) => {
    const res = await fetch(url, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: callSignal(API_CALL_MS, limits.until),
    });
    if (!res.ok) throw new Error(`${method} ${redact(url.split("?")[0])} -> ${res.status} ${redact((await res.text()).slice(0, 300))}`);
    const text = await res.text();
    return text ? JSON.parse(text) : {};
  };
}

/** Signs in, for work on files that already exist (no prepared template needed). */
export async function loadGoogleApi(src: GoogleSource = {}, limits: CallLimits = {}): Promise<GoogleApi> {
  return apiWithToken(await accessToken(src), limits);
}

/** The ids, from coach_settings (db mode) or the config directory's files (disk mode); absent or empty ones are left out. */
export async function googleFiles(src: GoogleSource = {}): Promise<GoogleFiles> {
  return storeOf(src) === "db" ? getGoogleFiles(dbFor(src)) : diskGoogleFiles(src.dir ?? googleConfigDir());
}

/** What the config directory's files hold, as `GoogleFiles` (what scripts/import-google-settings.ts copies). */
export function diskGoogleFiles(dir = googleConfigDir()): GoogleFiles {
  const read = (name: string) => {
    try {
      return readFileSync(join(/* turbopackIgnore: true */ dir, name), "utf8").trim();
    } catch {
      return "";
    }
  };
  let serviceAccountEmail: unknown;
  try {
    serviceAccountEmail = readJson(dir, "sa.json").client_email;
  } catch {
    // optional
  }
  return cleanGoogleFiles({
    templateId: read("template-id"),
    preparedTemplateId: read("prepared-template-id"),
    testSheetId: read("test-sheet-id"),
    inboxFolderId: read("checkin-inbox-folder-id"),
    doneFolderId: read("checkin-done-folder-id"),
    serviceAccountEmail,
  });
}

/** Reads the settings and signs in; the prepared template id must have been saved (see `prepared-template-id`). */
export async function loadGoogleSettings(src: GoogleSource = {}): Promise<GoogleSettings> {
  let preparedId: string;
  if (storeOf(src) === "db") {
    preparedId = (await getGoogleFiles(dbFor(src))).preparedTemplateId ?? "";
    if (!preparedId) throw new Error("No prepared template is set up yet (its id is not in the server's Google settings; see scripts/import-google-settings.ts).");
  } else {
    const dir = src.dir ?? googleConfigDir();
    try {
      preparedId = readFileSync(join(dir, "prepared-template-id"), "utf8").trim();
    } catch {
      throw new Error("No prepared template is set up yet (prepared-template-id is missing from the Google config directory).");
    }
    if (!preparedId) throw new Error("prepared-template-id in the Google config directory is empty.");
  }
  return { api: apiWithToken(await accessToken(src)), preparedId, allowedEmails: await serviceAccountEmails(src) };
}

/**
 * The ids of the app's own files (the master template, the prepared template and the working test sheet), which are
 * never a client's sheet. One that is not set up is skipped.
 */
export async function reservedSheetIds(src: GoogleSource = {}): Promise<string[]> {
  const f = await googleFiles(src);
  return [f.templateId, f.preparedTemplateId, f.testSheetId].filter((id): id is string => !!id);
}

/** The service account's address (optional; empty when there is none), which may see the private folders. */
export async function serviceAccountEmails(src: GoogleSource = {}): Promise<string[]> {
  const { serviceAccountEmail } = await googleFiles(src);
  return serviceAccountEmail ? [serviceAccountEmail] : [];
}
