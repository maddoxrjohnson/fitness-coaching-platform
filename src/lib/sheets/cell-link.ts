/**
 * When a cell's link opens the address its text shows, shared by the app's cell writes (which set such a link) and the
 * readers of hand-typed tabs (which accept it). Pure.
 */

/**
 * Whether a link opens the address its text shows: the same text, or the one spelling Sheets was seen to add (22 Nov
 * 2026: a typed "https://example.com" links to "https://example.com/"), the slash of an empty path. Nothing wider is
 * taken, and text holding a space or line break never is, since URL parsing would drop or encode it.
 */
export const sameAddress = (uri: string, text: string): boolean => {
  if (/\s/u.test(text)) return false;
  if (uri === text) return true;
  if (uri !== `${text}/`) return false;
  try {
    const url = new URL(text);
    return (url.protocol === "https:" || url.protocol === "http:") && url.pathname === "/" && url.search === "" && url.hash === "" && url.href === uri;
  } catch {
    return false;
  }
};

/** A host name of dotted labels of letters, digits and inner hyphens (no IP address in brackets, no underscore). */
const HOST = "[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+";
/** Text that is one plain email address: letters, digits, ".", "_", "+" or "-", one "@", then a host name. No comma, semicolon or percent, which mail apps read as more recipients or as escapes. */
const EMAIL_LIKE = new RegExp(`^[A-Za-z0-9._+-]+@${HOST}$`, "iu");
/** Only the characters a URL may hold as written (RFC 3986), percent escapes in capitals; no brackets, "|", "^", braces or the like, which Sheets might store another way. */
const URL_CHARS = /^(?:[A-Za-z0-9\-._~:/?#@!$&'()*+,;=]|%[0-9A-F]{2})+$/u;
const HOST_NAME = new RegExp(`^${HOST}$`, "u");

/**
 * The link the app sets on a cell it writes `text` to, or undefined for none (the write then clears any link there).
 * A link only when the whole trimmed text is one http(s) address of plain URL characters, with a dotted host name
 * and no user name or password, whose parsed form is the text itself, or the text plus the slash of an empty path
 * (Sheets' own spelling, which `sameAddress` accepts); the link is that parsed form. Anything URL parsing would change
 * (a capital in the host, a space, a backslash, a dot segment, non-ASCII) or Sheets might (a "|", a bracket, a
 * lowercase escape) gets no link and stays plain text, so a reader always accepts what the app wrote and Google never
 * refuses the write for it. With `mailto` (the Dashboard's email cell), text that is one plain email address is
 * linked as "mailto:" plus itself.
 */
export function writtenLink(text: string, { mailto = false }: { mailto?: boolean } = {}): string | undefined {
  const trimmed = text.trim();
  if (trimmed === "" || /\s/u.test(trimmed)) return undefined;
  if (mailto && EMAIL_LIKE.test(trimmed)) {
    const uri = `mailto:${trimmed}`;
    return parsedHref(uri) === uri ? uri : undefined;
  }
  if (!/^https?:\/\//u.test(trimmed) || !URL_CHARS.test(trimmed)) return undefined;
  const url = parsed(trimmed);
  // An address with a user name or password is left as text: "https://example.com@example.org" opens example.org.
  if (url === undefined || url.username !== "" || url.password !== "" || !HOST_NAME.test(url.hostname)) return undefined;
  return sameAddress(url.href, trimmed) ? url.href : undefined;
}

const parsed = (text: string): URL | undefined => {
  try {
    return new URL(text);
  } catch {
    return undefined;
  }
};

const parsedHref = (text: string): string | undefined => parsed(text)?.href;
