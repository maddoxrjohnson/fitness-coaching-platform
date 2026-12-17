import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import type { TestProject } from "vitest/node";

/**
 * Runs initdb once per test run and saves the empty cluster for `testPg()` to load. A cold `new PGlite()` costs about
 * 2s and 600MB of RSS; loading this costs about 0.3s and 200MB, and that gap is what made parallel test files time out.
 */
export default async function setup(project: TestProject) {
  // If anything below hangs, the event loop drains and vitest exits 0 with no tests run, which would pass CI.
  process.exitCode = 1;
  const dir = mkdtempSync(join(tmpdir(), "coach-platform-test-pg-"));
  const file = join(dir, "empty-cluster.tar");
  const pg = new PGlite();
  await pg.waitReady; // Must come first: dumpDataDir holds the query lock while it waits, so the boot never finishes.
  const dump = await pg.dumpDataDir("none");
  await pg.close();
  writeFileSync(file, Buffer.from(await dump.arrayBuffer()));
  project.provide("pgSnapshot", file);
  process.exitCode = undefined;
  return () => rmSync(dir, { recursive: true, force: true });
}

declare module "vitest" {
  export interface ProvidedContext {
    pgSnapshot: string;
  }
}
