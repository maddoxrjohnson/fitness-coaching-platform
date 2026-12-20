import { DrizzleQueryError } from "drizzle-orm";
import Stripe from "stripe";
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

  it("names a Stripe error by its type, since Stripe leaves its name as Error", () => {
    const err = new Stripe.errors.StripeAuthenticationError({ message: "Invalid API Key provided: sk_test_x", type: "invalid_request_error" });
    expect(errorFields(err)).toEqual({ error: "StripeAuthenticationError" });
    expect(errorFields(Object.assign(new Error("x"), { type: "casey" }))).toEqual({ error: "Error" });
  });

  it("drops a code that is not a short fixed identifier", () => {
    expect(errorFields(Object.assign(new Error("x"), { code: "casey@example.com" }))).toEqual({ error: "Error" });
    expect(errorFields(Object.assign(new Error("x"), { code: 42 }))).toEqual({ error: "Error" });
  });

  it("knows a postgres.js error by its fields when the bundle has minified its name", () => {
    const minified = (code: string) =>
      Object.assign(new Error("lock not available"), { name: "i", code, severity: "ERROR", routine: "ProcessInterrupts" });
    expect(errorFields(minified("55P03"))).toEqual({ error: "PostgresError", code: "55P03" });
    expect(errorFields(new DrizzleQueryError("select 1", [], minified("55P03")))).toEqual({ error: "PostgresError", code: "55P03" });
    // Neon's proxy answers its own errors with S, C and M only: postgres.js sets severity_local, not severity or routine.
    const proxy = Object.assign(new Error("compute time quota exceeded"), { name: "i", code: "XX000", severity_local: "ERROR" });
    expect(errorFields(proxy)).toEqual({ error: "PostgresError", code: "XX000" });
  });

  it("calls an error with a minified name and no postgres fields Error", () => {
    expect(errorFields(Object.assign(new Error("x"), { name: "i" }))).toEqual({ error: "Error" });
    expect(errorFields(Object.assign(new Error("x"), { name: "aB" }))).toEqual({ error: "Error" });
  });

  it("names a thrown non-error unknown", () => {
    expect(errorFields("boom")).toEqual({ error: "unknown" });
    expect(errorFields(null)).toEqual({ error: "unknown" });
  });
});
