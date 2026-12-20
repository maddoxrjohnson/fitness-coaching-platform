/** A class name as written, not one the production bundle has minified to a letter or two. */
const CLASS_NAME = /^[A-Z][A-Za-z0-9]{2,59}$/;

/**
 * postgres.js copies the server's error fields onto its error: a severity (S as `severity_local`, V as `severity`) and
 * an SQLSTATE. Neon's proxy sends only S, C and M for its own errors (quota, suspended compute, wrong password), so
 * either severity counts and nothing else is required.
 */
function isPostgresError(e: Error): boolean {
  const { severity, severity_local, code } = e as { severity?: unknown; severity_local?: unknown; code?: unknown };
  return (typeof severity === "string" || typeof severity_local === "string") && typeof code === "string" && /^[0-9A-Z]{5}$/.test(code);
}

/**
 * What a failure log may say about an error: its name and a short fixed code (an SQLSTATE such as 42501, or a Node code
 * such as ECONNREFUSED), never its message, which for a failed query holds the query and its parameters (someone's
 * details). drizzle-orm wraps every failed query in a DrizzleQueryError whose `cause` is the driver's error, so the
 * cause's name and code are used when the error itself has none. Stripe's errors are all named "Error"; their class is in
 * `type`. The production bundle minifies class names, so postgres.js's error (named from its constructor) can arrive as
 * "i": only a name shaped like a class name is used, and a postgres.js error is told by its fields instead.
 */
export function errorFields(err: unknown): { error: string; code?: string } {
  const cause = err instanceof Error ? err.cause : undefined;
  const nameOf = (e: unknown) => {
    if (!(e instanceof Error)) return undefined;
    if (e.name !== "Error" && CLASS_NAME.test(e.name)) return e.name;
    if (isPostgresError(e)) return "PostgresError";
    const type = (e as { type?: unknown }).type;
    return typeof type === "string" && /^Stripe[A-Za-z]{1,40}$/.test(type) ? type : undefined;
  };
  const codeOf = (e: unknown) => {
    const code = (e as { code?: unknown } | null | undefined)?.code;
    return typeof code === "string" && /^[A-Z0-9_]{1,40}$/.test(code) ? code : undefined;
  };
  const error = nameOf(err) ?? nameOf(cause) ?? (err instanceof Error ? "Error" : "unknown");
  const code = codeOf(err) ?? codeOf(cause);
  return code ? { error, code } : { error };
}
