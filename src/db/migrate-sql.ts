import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Applies every drizzle/*.sql migration in order through any "run this SQL" function. */
export async function applyMigrations(exec: (sql: string) => Promise<unknown>, dir = "drizzle"): Promise<void> {
  const files = readdirSync(/* turbopackIgnore: true */ dir)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  for (const f of files) {
    for (const stmt of readFileSync(join(/* turbopackIgnore: true */ dir, f), "utf8").split("--> statement-breakpoint")) {
      if (stmt.trim()) await exec(stmt);
    }
  }
}
