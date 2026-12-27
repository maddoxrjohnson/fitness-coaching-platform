/** Hosts on this machine: the local Docker Postgres and tests, which have no TLS. */
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/** A host as postgres.js splits it: a name, or an IPv6 address in brackets, with a numeric port or none. */
const HOST = /^(\[[^\]]*\]|[^:[\]]*)(:\d*)?$/;

/** The hosts of a URL, cut out as postgres.js does: after the last "@", up to the first "/" or "?". */
function hostsOf(url: string): string {
  const authority = url.slice(url.indexOf("://") + 3).split(/[?/]/)[0];
  return authority.slice(authority.lastIndexOf("@") + 1);
}

/** The parameters of a URL's query, each as written. */
function paramsOf(url: string): string[] {
  const q = url.indexOf("?");
  return q === -1 ? [] : url.slice(q + 1).split("&").filter((p) => p !== "");
}

/** A parameter's name, decoded as postgres.js does ("%68ost=x" is `host`). */
function nameOf(param: string): string {
  return new URL(`postgres://x/?${param}`).searchParams.keys().next().value ?? "";
}

/**
 * True when the URL's one host is on this machine. A list of hosts ("a,b", tried in order) is never local, nor is a URL
 * with a `host` parameter: postgres.js connects to that one instead.
 */
function isLocal(url: string): boolean {
  const host = hostsOf(url);
  if (host.includes(",") || paramsOf(url).some((p) => nameOf(p) === "host")) return false;
  return LOCAL_HOSTS.has((host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : host.split(":")[0]).toLowerCase());
}

/**
 * Whether what postgres.js takes for the URL's hosts are its hosts. It checks nothing itself: after an unencoded "/" or
 * "?" in a password, it looks up a piece of that password as a host name, and the "not found" error quotes it. Such a
 * URL still has its real "@" further on, so an "@" past the hosts is refused too.
 */
function readable(url: string): boolean {
  const scheme = /^[a-z][a-z\d+.-]*:\/\//i.exec(url)?.[0];
  if (!scheme || /[/?][^]*@/.test(url.slice(scheme.length))) return false;
  return hostsOf(url).split(",").every((h) => HOST.test(h) && URL.canParse(`postgres://${h}`));
}

/**
 * The database URL for postgres.js (the app, the scripts and drizzle-kit, which uses postgres.js here too).
 *
 * - A remote host always gets `sslmode=verify-full`, whatever the URL said: postgres.js reads `sslmode=require` as
 *   "encrypt but skip the certificate", so a copied Neon URL would accept anyone's certificate. With `verify-full`
 *   it checks the certificate against Node's CAs and the host name. `sslrootcert` is dropped: "system" means the same,
 *   and a file would replace Node's CAs.
 * - A local host (no TLS there) keeps the URL's own `sslmode`, or none.
 * - libpq's `channel_binding` is dropped, which leaves postgres.js on "prefer": it binds the sign-in to the server's
 *   certificate whenever the server offers that. "require" (in a copied Neon URL) would refuse a server that does not,
 *   and a local one has no TLS to bind to. The verified certificate is what stops a man in the middle. The libpq tools
 *   (psql, pg_dump) keep the URL as it is.
 *
 * Every other parameter stays as written, and whitespace around the URL is dropped. An empty URL stays empty; a blank
 * one, one with a "#", or one that cannot be read, is refused with an error that quotes none of it.
 */
export function postgresUrl(given: string): string {
  if (given === "") return given;
  const url = given.trim();
  // A "#" could hide the appended sslmode from postgres.js (a fragment), so such a URL is refused.
  if (url.includes("#")) throw new Error("a database URL must not contain \"#\" (percent-encode it as %23)");
  // Refused here, before postgres.js can put a piece of the password in a connection error, and so in the log. Checked
  // on the URL as given: a parameter dropped below could take the "@" that gives such a URL away with it.
  if (!readable(url)) {
    throw Object.assign(new TypeError('the database URL cannot be read: check its host and port, and percent-encode any "/", "?" or "@" in the password and any "@" after the host'), { code: "ERR_INVALID_URL" });
  }
  const local = isLocal(url);
  const q = url.indexOf("?");
  const base = q === -1 ? url : url.slice(0, q);
  const dropped = local ? ["channel_binding"] : ["channel_binding", "sslmode", "sslrootcert"];
  const kept = paramsOf(url).filter((p) => !dropped.includes(nameOf(p)));
  if (!local) kept.push("sslmode=verify-full");
  return kept.length > 0 ? `${base}?${kept.join("&")}` : base;
}
