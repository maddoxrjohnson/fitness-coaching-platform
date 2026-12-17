/**
 * The shape of one call to Google that the sheet modules take as a parameter. It lives in its own module because the
 * draft, protection, restyle and Google API modules all use it and import one another; holding it in any of them
 * would make the others import back the module that imports them.
 */

/** One authenticated call to Google (the caller supplies the token); returns the parsed JSON body, throws on an error status. */
export type GoogleApi = (method: "GET" | "POST" | "DELETE", url: string, body?: unknown) => Promise<unknown>;
