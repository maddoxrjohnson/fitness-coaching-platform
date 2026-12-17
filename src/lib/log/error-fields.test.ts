import { DrizzleQueryError } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { errorFields } from "./error-fields";

// Made-up details only.
const pgError = (code: string) => Object.assign(new Error("permission denied for table applications"), { name: "PostgresError", code });

describe("errorFields", () => {
  it("reads the driver's name and code through drizzle's wrapper, never the query or its parameters", () => {
    const err = new DrizzleQueryError("delete from checkouts where email = $1", ["casey@example.com"], pgError("42501"));
    const fields = errorFields(err);
    expect(fields).toEqual({ error: "PostgresError", code: "42501" });
    expect(JSON.stringify(fields)).not.toMatch(/casey|Failed query|permission/);
  });

  it("reads a refused connection's code", () => {
    const cause = Object.assign(new Error("connect ECONNREFUSED 10.0.0.1:5432"), { code: "ECONNREFUSED" });
    expect(errorFields(new DrizzleQueryError("select 1", [], cause))).toEqual({ error: "Error", code: "ECONNREFUSED" });
  });

  it("keeps an error's own name and code", () => {
    expect(errorFields(Object.assign(new TypeError("x"), { code: "ERR_X" }))).toEqual({ error: "TypeError", code: "ERR_X" });
  });

  it("drops a code that is not a short fixed identifier", () => {
    expect(errorFields(Object.assign(new Error("x"), { code: "casey@example.com" }))).toEqual({ error: "Error" });
    expect(errorFields(Object.assign(new Error("x"), { code: 42 }))).toEqual({ error: "Error" });
  });

  it("names a thrown non-error unknown", () => {
    expect(errorFields("boom")).toEqual({ error: "unknown" });
    expect(errorFields(null)).toEqual({ error: "unknown" });
  });
});
