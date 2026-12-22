/**
 * Where the coach app keeps its Google sign-in and file ids, and the settings the server's "Connect Google" needs.
 * Pure apart from reading the environment, so the proxy and tests can use it. Errors name a variable, never its value.
 */

export type Env = Record<string, string | undefined>;

/** The callback Google sends the coach back to after consent (the proxy lets it through without a session). */
export const GOOGLE_CALLBACK_PATH = "/app/settings/google/callback";

/**
 * Which store Google access reads: "db" (the refresh token and ids in coach_settings, the server's) on the coach-only
 * copy (always, whatever GOOGLE_STORE says; the server has no config folder) or when GOOGLE_STORE=db, "disk" (the
 * local files in the Google config directory) when GOOGLE_STORE is unset or "disk". Never falls back to the disk.
 */
export function googleStore(env: Env = process.env): "db" | "disk" {
  const wanted = env.GOOGLE_STORE ?? "";
  if (wanted !== "" && wanted !== "disk" && wanted !== "db") throw new Error('GOOGLE_STORE must be "db", "disk" or unset.');
  return env.COACH_ONLY === "1" || wanted === "db" ? "db" : "disk";
}

/**
 * The store for wording only, never for access: with an unknown GOOGLE_STORE, which fails every Google call with its own
 * message, the best guess.
 */
export function googleStoreOrGuess(env: Env = process.env): "db" | "disk" {
  try {
    return googleStore(env);
  } catch {
    return env.COACH_ONLY === "1" ? "db" : "disk";
  }
}

/**
 * Why something only the server's copy does (Google kept in the database) cannot run on this one, or null when it can:
 * `onDisk` for a copy that keeps Google on disk, or an unknown GOOGLE_STORE's own message.
 */
export function dbStoreRefusal(onDisk: string, env: Env = process.env): string | null {
  try {
    return googleStore(env) === "db" ? null : onDisk;
  } catch (e) {
    return e instanceof Error ? e.message : "Google is not set up on this server.";
  }
}

/** An environment variable that must be set; the error names it, never a value. */
function requiredEnv(env: Env, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`${name} is not set; Google cannot be used until it is.`);
  return value;
}

/** The Web OAuth client's id and secret (GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET). */
export const oauthClient = (env: Env = process.env) => ({
  clientId: requiredEnv(env, "GOOGLE_CLIENT_ID"),
  clientSecret: requiredEnv(env, "GOOGLE_CLIENT_SECRET"),
});

/**
 * The coach app's origin from COACH_URL (e.g. https://coach.777training.com): https only, except http://localhost or
 * http://127.0.0.1 with a port for local testing. No path, query or credentials.
 */
export function coachOrigin(env: Env = process.env): string {
  const raw = requiredEnv(env, "COACH_URL");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("COACH_URL is not a valid address.");
  }
  const local = url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1") && url.port !== "";
  if (url.protocol !== "https:" && !local) throw new Error("COACH_URL must start with https:// (http only for localhost or 127.0.0.1 with a port).");
  if (url.username || url.password || url.search || url.hash || (url.pathname !== "/" && url.pathname !== "")) {
    throw new Error("COACH_URL must be the app's origin only, with no path, query or sign-in.");
  }
  return url.origin;
}

export const googleRedirectUri = (env: Env = process.env) => `${coachOrigin(env)}${GOOGLE_CALLBACK_PATH}`;
