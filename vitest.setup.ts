import { afterAll, afterEach } from "vitest";
import { closeTestPgs } from "./src/db/test-pg";

// Runs in every test file. Hooks run as a stack, so this afterEach runs after the file's own afterEach hooks, and a
// test's databases stay open for all of them.
afterEach(() => closeTestPgs("test"));
afterAll(() => closeTestPgs("file"));
