import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { inject, TestRunner } from "vitest";

let snapshot: Blob | undefined;

// Every instance testPg makes, and whether it belongs to a test (made while a test runs, its beforeEach hooks
// included) or to the file (made at the top, in a describe body or in a beforeAll). vitest.setup.ts closes a test's
// instances after that test and the file's after the file: each holds a whole Postgres in WASM memory, and a file that
// made one per test without closing it took the CI runner's memory to 2.9 GB with one worker.
let open: { pg: PGlite; scope: "test" | "file" }[] = [];

/**
 * An in-memory Postgres for tests: empty, with no migrations applied, like `new PGlite()` but loaded from the
 * snapshot `vitest.global-setup.ts` saves, so it skips initdb. It is closed for you when the test (or, if made outside
 * a test, the file) that made it ends; closing it yourself as well is fine.
 */
export function testPg(): PGlite {
  snapshot ??= new Blob([readFileSync(inject("pgSnapshot"))]);
  const pg = new PGlite({ loadDataDir: snapshot });
  // Closing twice, even overlapping, is fine: a file's own cleanup (a function returned from beforeEach) runs after
  // vitest.setup.ts's afterEach has closed it, and a second close() of a PGlite throws.
  const close = pg.close.bind(pg);
  let closing: Promise<void> | undefined;
  pg.close = () => (closing ??= close());
  // vitest sets the current test before that test's beforeEach hooks run and clears it after its afterEach hooks.
  open.push({ pg, scope: TestRunner.getCurrentTest() ? "test" : "file" });
  return pg;
}

/** For vitest.setup.ts: closes the instances of the scope that just ended ("test", or "file" for everything left). */
export async function closeTestPgs(ended: "test" | "file"): Promise<void> {
  const closing = ended === "file" ? open : open.filter((o) => o.scope === "test");
  open = ended === "file" ? [] : open.filter((o) => o.scope === "file");
  await Promise.all(closing.map(({ pg }) => pg.close()));
}
