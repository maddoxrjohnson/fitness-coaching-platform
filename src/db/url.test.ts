import { describe, expect, it } from "vitest";
import { postgresUrl } from "./url";

// Made-up hosts and passwords only (example.com, so the source scan for real email addresses passes).
describe("postgresUrl", () => {
  const base = "postgresql://user:p%40ss@example.com/app"; // trufflehog:ignore (fixture urls)

  it("refuses a URL with a fragment, which could hide the host or the sslmode", () => {
    expect(() => postgresUrl("postgres://u:p@example.com#@localhost/db")).toThrow(/#/); // trufflehog:ignore
    expect(() => postgresUrl(`${base}#x`)).toThrow(/#/);
  });

  it("verifies a remote server's certificate and host name, whatever sslmode the URL had", () => {
    expect(postgresUrl(`${base}?sslmode=require&channel_binding=require`)).toBe(`${base}?sslmode=verify-full`);
    expect(postgresUrl(`${base}?channel_binding=require&sslmode=require`)).toBe(`${base}?sslmode=verify-full`);
    expect(postgresUrl(base)).toBe(`${base}?sslmode=verify-full`);
    expect(postgresUrl(`${base}?sslmode=disable`)).toBe(`${base}?sslmode=verify-full`);
    expect(postgresUrl(`${base}?sslmode=prefer&sslrootcert=system`)).toBe(`${base}?sslmode=verify-full`);
    expect(postgresUrl("postgres://u:p@10.0.0.5:5432/db")).toBe("postgres://u:p@10.0.0.5:5432/db?sslmode=verify-full"); // trufflehog:ignore
    expect(postgresUrl("postgres://localhost:p@example.com/db")).toBe("postgres://localhost:p@example.com/db?sslmode=verify-full"); // trufflehog:ignore
  });

  it("keeps every other parameter as written", () => {
    expect(postgresUrl(`${base}?sslmode=require&application_name=x&xchannel_binding=1`)).toBe(
      `${base}?application_name=x&xchannel_binding=1&sslmode=verify-full`,
    );
  });

  it("leaves a local URL's TLS setting alone, dropping only channel_binding", () => {
    expect(postgresUrl("postgres://u:p@127.0.0.1:5433/coach")).toBe("postgres://u:p@127.0.0.1:5433/coach");
    expect(postgresUrl("postgres://u:p@localhost/coach?sslmode=require")).toBe("postgres://u:p@localhost/coach?sslmode=require");
    expect(postgresUrl("postgres://u:p@[::1]:5433/coach?channel_binding=require")).toBe("postgres://u:p@[::1]:5433/coach");
    expect(postgresUrl("postgres://u:p@Localhost:5433/coach")).toBe("postgres://u:p@Localhost:5433/coach"); // trufflehog:ignore
  });

  it("treats a host list as remote, and leaves an empty URL empty", () => {
    expect(postgresUrl("postgres://u:p@localhost:5432,db.example.com:5432/app")).toBe( // trufflehog:ignore
      "postgres://u:p@localhost:5432,db.example.com:5432/app?sslmode=verify-full", // trufflehog:ignore
    );
    expect(postgresUrl("")).toBe("");
  });

  it("gives postgres.js verify-full and sends no TLS parameter to the server as a setting", async () => {
    const { default: postgres } = await import("postgres");
    const sql = postgres(postgresUrl(`${base}?sslmode=require&sslrootcert=system&channel_binding=require`), { max: 1 });
    expect(sql.options.ssl).toBe("verify-full");
    expect(Object.keys(sql.options.connection)).toEqual(["application_name"]);
    await sql.end();
    const local = postgres(postgresUrl("postgres://u:p@127.0.0.1:5433/coach"), { max: 1 });
    expect(local.options.ssl).toBe(false);
    await local.end();
  });
});
