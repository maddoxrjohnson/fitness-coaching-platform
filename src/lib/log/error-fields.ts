/**
 * What a failure log may say about an error: its name and a short fixed code (an SQLSTATE such as 42501, or a Node code
 * such as ECONNREFUSED), never its message, which for a failed query holds the query and its parameters (someone's
 * details). drizzle-orm wraps every failed query in a DrizzleQueryError whose `cause` is the driver's error, so the
 * cause's name and code are used when the error itself has none.
 */
export function errorFields(err: unknown): { error: string; code?: string } {
  const cause = err instanceof Error ? err.cause : undefined;
  const nameOf = (e: unknown) => (e instanceof Error && e.name !== "Error" ? e.name : undefined);
  const codeOf = (e: unknown) => {
    const code = (e as { code?: unknown } | null | undefined)?.code;
    return typeof code === "string" && /^[A-Z0-9_]{1,40}$/.test(code) ? code : undefined;
  };
  const error = nameOf(err) ?? nameOf(cause) ?? (err instanceof Error ? "Error" : "unknown");
  const code = codeOf(err) ?? codeOf(cause);
  return code ? { error, code } : { error };
}
