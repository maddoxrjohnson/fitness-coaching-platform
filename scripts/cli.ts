/** What the command-line scripts share: one way to open the database, and one way to report a failure. */
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "../src/db/schema";
import type { Db } from "../src/db/types";
import { postgresUrl } from "../src/db/url";
import { printableError } from "../src/lib/sheets/google-api";

/** Runs `work` on the database at `url` (a remote server's certificate is verified, see postgresUrl), then closes it. */
export async function withDb<T>(url: string, work: (db: Db) => Promise<T>, max = 1): Promise<T> {
  const sql = postgres(postgresUrl(url), { max });
  try {
    return await work(drizzle(sql, { schema }));
  } finally {
    await sql.end();
  }
}

/** Runs a script. A failure is printed without a query's values or a long id, and exits 1. */
export function run(main: () => Promise<void>): void {
  main().catch((e) => {
    console.error(printableError(e));
    process.exit(1);
  });
}

/** An error whose message is the script's own, safe to print. */
export class UsageError extends Error {}

/**
 * As `run`, for a script whose errors can quote an id, a key or the database's address: the message is printed only for
 * a UsageError or one of `safe`; any other error gives its code or class name.
 */
export function runPrivate(main: () => Promise<void>, safe: (new (...args: never[]) => Error)[] = []): void {
  main().catch((e) => {
    const code = (e as NodeJS.ErrnoException)?.code;
    if ([UsageError, ...safe].some((c) => e instanceof c)) console.error(e.message);
    else console.error(`failed: ${typeof code === "string" ? code : (e as object)?.constructor?.name || "unknown error"}`);
    process.exit(1);
  });
}
