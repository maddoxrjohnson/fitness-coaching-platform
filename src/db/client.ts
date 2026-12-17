import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { isCoachOnly, isDemo, isSiteOnly } from "../lib/demo";
import { applyMigrations } from "./migrate-sql";
import { seedDemo, withStableIds } from "./seed-demo";
import * as schema from "./schema";
import type { Db } from "./types";
import { postgresUrl } from "./url";

const g = globalThis as unknown as { __coachDb?: Promise<Db> };

/**
 * The real database's URL, or null for the demo. Neither hosted copy falls back to the demo: a missing URL there is a
 * setup mistake, and the demo would quietly throw away every application and checkout, or show the coach fake clients.
 * Both copies' flags at once is also a mistake, and which role's database was meant is unknown, so nothing opens.
 */
export function databaseUrl(): string | null {
  const url = process.env.DATABASE_URL;
  if (isSiteOnly() && isCoachOnly()) throw new Error("SITE_ONLY=1 and COACH_ONLY=1 are both set; a deployment is one or the other");
  if (!url && isSiteOnly()) throw new Error("DATABASE_URL is not set, and SITE_ONLY=1 never uses the demo database");
  if (!url && isCoachOnly()) throw new Error("DATABASE_URL is not set, and COACH_ONLY=1 never uses the demo database");
  return isDemo() ? null : (url as string);
}

async function init(): Promise<Db> {
  const url = databaseUrl();
  if (url) {
    // Real database: migrations are applied separately (drizzle-kit migrate), never at request time. A small pool
    // whose idle connections close, so a quiet server holds none and the database host can suspend.
    // A copied Neon URL works as it is, and a remote server's certificate is always verified (see postgresUrl).
    return drizzlePostgres(postgres(postgresUrl(url), { max: 5, idle_timeout: 20 }), { schema });
  }
  const pg = new PGlite(process.env.PGLITE_DIR);
  // A kept PGLITE_DIR is already migrated (scripts/demo-checkin-fixture.ts leaves one), and the SQL cannot run twice.
  const { rows } = await pg.query<{ found: string | null }>("select to_regclass('public.clients') as found");
  if (!rows[0].found) await applyMigrations((s) => pg.exec(s));
  const db = drizzlePglite(pg, { schema });
  await withStableIds(pg, () => seedDemo(db));
  return db;
}

/** One database per server process (survives dev hot reloads). */
export function getDb(): Promise<Db> {
  g.__coachDb ??= init();
  return g.__coachDb;
}
