type DriverError = { code?: string; constraint_name?: string; constraint?: string; message?: string; cause?: unknown };

/**
 * Whether a failed write broke the unique index `constraint`: two saves of the same value at once, where the index
 * stopped the second. drizzle wraps the driver's error in its own, so the causes are looked at too; postgres.js names
 * the index in `constraint_name`, PGlite in `constraint`.
 */
export function isUniqueViolation(e: unknown, constraint: string): boolean {
  for (let err = e as DriverError | undefined, i = 0; err && i < 3; err = err.cause as DriverError | undefined, i++) {
    if (err.code === "23505" && `${err.constraint_name ?? err.constraint ?? err.message ?? ""}`.includes(constraint)) return true;
  }
  return false;
}
