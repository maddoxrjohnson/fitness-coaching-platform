import type { PgDatabase } from "drizzle-orm/pg-core";
import type * as schema from "./schema";

/** Works with any Postgres driver (postgres.js in production, PGlite in dev and tests). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Db = PgDatabase<any, typeof schema>;

/** The rows of a `db.execute`: postgres.js gives them back as an array, PGlite as `{ rows }`. */
export const rowsOf = <T>(res: unknown): T[] => (Array.isArray(res) ? res : (res as { rows: T[] }).rows);
