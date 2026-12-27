import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import { postgresUrl } from "./url";

// Made-up hosts and passwords only (example.com, so the source scan for real email addresses passes).
describe("postgresUrl", () => {
  const base = "postgresql://user:p%40ss@example.com/app"; // trufflehog:ignore (fixture urls)

  it("refuses a URL with a fragment, which could hide the sslmode", () => {
    expect(() => postgresUrl("postgres://u:p@example.com#@localhost/db")).toThrow(/#/); // trufflehog:ignore
    expect(() => postgresUrl(`${base}#x`)).toThrow(/#/);
  });

  it("refuses a URL postgres.js cannot read, without quoting any of it, as Node's own error does", () => {
    const unreadable = [
      "postgres://user:fake/pa?ss@example.com/app", // trufflehog:ignore
      "postgres://user:fakepass@example.com:54x/app", // trufflehog:ignore
      "db.example.com/app?x=fakepass",
      "postgres://user:fakepass@example.com:54 32", // trufflehog:ignore
      // postgres.js would take what stands before the first "/" or "?" as hosts: a piece of the password.
      "postgres://user:x@fake/rest@example.com/app", // trufflehog:ignore
      "postgres://user:x@fake?rest@example.com/app", // trufflehog:ignore
      "postgres://user:12/fake@example.com/app", // trufflehog:ignore
      // The same, where the piece with the "@" is in a parameter that is dropped.
      "postgres://user:x@localhost?channel_binding=fake@example.com/app", // trufflehog:ignore
      // Blank, not empty: postgres.js would open localhost, or PGHOST.
      "  ",
      "postgres://user:x@fake,z%21:w/rest@example.com/app", // trufflehog:ignore
    ];
    for (const url of unreadable) {
      let thrown: unknown;
      try {
        postgresUrl(url);
      } catch (e) {
        thrown = e;
      }
      expect(thrown).toMatchObject({ name: "TypeError", code: "ERR_INVALID_URL", message: expect.stringContaining("database URL") });
      expect(inspect(thrown)).not.toMatch(/fake|db\.example/);
    }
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

  it("treats a URL with a host parameter as remote, since postgres.js connects to that host", async () => {
    const { default: postgres } = await import("postgres");
    for (const key of ["host", "%68ost", "ho\tst"]) {
      const url = postgresUrl(`postgres://u:p@localhost:5433/coach?sslmode=disable&${key}=db.example.com`); // trufflehog:ignore
      const sql = postgres(url, { max: 1 });
      expect(sql.options).toMatchObject({ host: ["db.example.com"], ssl: "verify-full" });
      await sql.end();
    }
    expect(postgresUrl("postgres://u:p@localhost:5433/coach?application_name=host")).toBe("postgres://u:p@localhost:5433/coach?application_name=host"); // trufflehog:ignore
  });

  it("reads the hosts as postgres.js does", async () => {
    const { default: postgres } = await import("postgres");
    const read = async (url: string) => {
      const sql = postgres(postgresUrl(url), { max: 1 });
      await sql.end();
      return sql.options.host;
    };
    expect(await read("postgres://u:p@ss@example.com/app")).toEqual(["example.com"]); // trufflehog:ignore
    expect(await read("postgres://u:p@example.com:1,db.example.com:2/app")).toEqual(["example.com", "db.example.com"]); // trufflehog:ignore
    expect(await read("postgres://u:p@[::1]:5433/coach")).toEqual(["::1"]); // trufflehog:ignore
    // An "@" in the password: the host is after the last one, for the TLS decision too.
    expect(postgresUrl("postgres://u:p@s:s@localhost:5433/coach")).toBe("postgres://u:p@s:s@localhost:5433/coach"); // trufflehog:ignore
    expect(postgresUrl("postgres://u:x@localhost:1@example.com/app")).toBe("postgres://u:x@localhost:1@example.com/app?sslmode=verify-full"); // trufflehog:ignore
  });

  it("drops whitespace around the URL, and a dropped parameter however its name is encoded", () => {
    expect(postgresUrl(` ${base}\n`)).toBe(`${base}?sslmode=verify-full`);
    expect(postgresUrl(`${base}?%73slrootcert=/ca.pem&channel%5Fbinding=require`)).toBe(`${base}?sslmode=verify-full`);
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
