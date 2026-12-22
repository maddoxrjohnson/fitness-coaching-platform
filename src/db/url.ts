/** Hosts on this machine: the local Docker Postgres and tests, which have no TLS. */
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/** True when the URL's one host is on this machine; a list of hosts ("a,b", tried in order) is never local. */
function isLocal(url: string): boolean {
  const authority = url.slice(url.indexOf("://") + 3).split(/[?/]/)[0];
  const host = authority.slice(authority.lastIndexOf("@") + 1);
  if (host.includes(",")) return false;
  return LOCAL_HOSTS.has((host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : host.split(":")[0]).toLowerCase());
}

/** Whether postgres.js can read the URL, parsed as it does: the hosts decoded, and of a list, the first. */
function readable(url: string): boolean {
  const authority = url.slice(url.indexOf("://") + 3).split(/[?/]/)[0];
  try {
    const hosts = decodeURIComponent(authority.slice(authority.indexOf("@") + 1));
    return URL.canParse(url.replace(hosts, hosts.split(",")[0]));
  } catch {
    return false;
  }
}

/**
 * The database URL for postgres.js (the app, the scripts and drizzle-kit, which uses postgres.js here too).
 *
 * - A remote host always gets `sslmode=verify-full`, whatever the URL said: postgres.js reads `sslmode=require` as
 *   "encrypt but skip the certificate", so a copied Neon URL would accept anyone's certificate. With `verify-full`
 *   it checks the certificate against Node's CAs and the host name. libpq's `sslrootcert=system` means the same,
 *   but postgres.js would also send it to the server as a setting, so it is dropped.
 * - A local host (no TLS there) keeps the URL's own `sslmode`, or none.
 * - libpq's `channel_binding` is dropped: postgres.js sends parameters it does not know to the server as settings,
 *   which fails with `unrecognized configuration parameter "channel_binding"`, and it signs in with plain
 *   SCRAM-SHA-256, never SCRAM-SHA-256-PLUS, so it cannot bind the channel anyway. The verified certificate is what
 *   stops a man in the middle. The libpq tools (psql, pg_dump) keep the URL as it is.
 *
 * Every other parameter stays as written. An empty URL stays empty; a URL with a "#", or one that cannot be read, is
 * refused with an error that quotes none of it.
 */
export function postgresUrl(url: string): string {
  if (url === "") return url;
  // A "#" would hide the host or the appended sslmode from postgres.js (a fragment), so such a URL is refused.
  if (url.includes("#")) throw new Error("a database URL must not contain \"#\" (percent-encode it as %23)");
  const local = isLocal(url);
  const q = url.indexOf("?");
  const base = q === -1 ? url : url.slice(0, q);
  const dropped = local ? ["channel_binding"] : ["channel_binding", "sslmode", "sslrootcert"];
  const kept = (q === -1 ? [] : url.slice(q + 1).split("&")).filter((p) => p !== "" && !dropped.includes(p.split("=")[0]));
  if (!local) kept.push("sslmode=verify-full");
  const out = kept.length > 0 ? `${base}?${kept.join("&")}` : base;
  // postgres.js would throw Node's own error, whose `input` is the whole URL, so the log would hold the password.
  if (!readable(out)) {
    throw Object.assign(new TypeError('the database URL cannot be read: check its host and port, and percent-encode any "/" or "?" in the password'), { code: "ERR_INVALID_URL" });
  }
  return out;
}
