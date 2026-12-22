import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GoogleNotConnected, GoogleTokenExpired, accessToken, callTimeoutMs, errorReason, googleFailure, printableError, redact, reservedSheetIds } from "./google-api";

describe("accessToken config errors", () => {
  it("never puts file text in the message, even when the JSON is cut off", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gcfg-"));
    writeFileSync(join(dir, "oauth-client.json"), '{"installed":{"client_secret":"SECRETPART');
    const err = await accessToken({ dir }).catch((e) => e);
    expect(err.message).toBe("oauth-client.json in the Google config directory is missing or not valid JSON.");
    expect(err.message).not.toContain("SECRETPART");
  });

  it("says which file has the wrong shape", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gcfg-"));
    writeFileSync(join(dir, "oauth-client.json"), "{}");
    writeFileSync(join(dir, "oauth-token.json"), "{}");
    await expect(accessToken({ dir })).rejects.toThrow(/not a Desktop OAuth client file/);
  });
});

describe("reservedSheetIds", () => {
  it("reads the app's own file ids, skipping absent and empty files", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gcfg-"));
    expect(await reservedSheetIds({ dir })).toEqual([]);
    writeFileSync(join(dir, "template-id"), "fakeTemplateId_00000000000001\n");
    writeFileSync(join(dir, "prepared-template-id"), "  ");
    expect(await reservedSheetIds({ dir })).toEqual(["fakeTemplateId_00000000000001"]);
  });
});

describe("printableError", () => {
  it("shows only the error code of a failed database query, never its parameters", () => {
    const failed = new Error('Failed query: select "id" from "clients" where "display_name" = $1\nparams: Made Up Name', { cause: Object.assign(new Error("connect refused"), { code: "ECONNREFUSED" }) });
    expect(printableError(failed)).toMatch(/^a database query failed \(ECONNREFUSED\)/);
    expect(printableError(failed)).not.toMatch(/Made Up|display_name|refused$/);
    expect(printableError(new Error("Failed query: insert\nparams: x"))).toMatch(/^a database query failed;/);
  });

  it("redacts ids in any other message and takes a thrown non-error as text", () => {
    expect(printableError(new Error("copy 1AbCdEfGhIjKlMnOpQrStUvWxYz0123 failed"))).toBe("copy <id> failed");
    expect(printableError("plain text")).toBe("plain text");
  });
});

describe("googleFailure and errorReason", () => {
  const failed = new Error('Failed query: update "clients" set "display_name" = $1\nparams: Made Up Name', { cause: { code: "40001" } });

  it("give an error's message with long ids replaced", () => {
    const e = new Error("GET https://sheets.example/1AbCdEfGhIjKlMnOpQrStUvWxYz0123 -> 503 try later");
    expect(googleFailure(e)).toBe("GET https://sheets.example/<id> -> 503 try later");
    expect(errorReason(e)).toBe(googleFailure(e));
    expect(errorReason("text")).toBe("unknown error");
  });

  it("keep an expired connection's own message, its command whole", () => {
    expect(googleFailure(new GoogleTokenExpired("disk"))).toBe(new GoogleTokenExpired("disk").message);
    expect(googleFailure(new GoogleNotConnected())).toBe("Google is not connected yet. Connect Google on Settings.");
  });

  it("never quote a failed database query: one throws it on, the other names its code", () => {
    expect(() => googleFailure(failed)).toThrow(failed);
    expect(errorReason(failed)).toMatch(/^a database query failed \(40001\)/);
    expect(errorReason(failed)).not.toMatch(/Made Up|display_name/);
  });
});

describe("redact", () => {
  it("replaces long ids and leaves short words", () => {
    expect(redact("copy 1AbCdEfGhIjKlMnOpQrStUvWxYz0123 failed")).toBe("copy <id> failed");
  });
});

describe("callTimeoutMs", () => {
  const now = Date.parse("2026-11-23T12:00:00Z");
  it("uses the fixed cap without an end, and cuts it to the time left before one, never under a second", () => {
    expect(callTimeoutMs(60_000, undefined, now)).toBe(60_000);
    expect(callTimeoutMs(60_000, new Date(now + 600_000), now)).toBe(60_000);
    expect(callTimeoutMs(60_000, new Date(now + 20_000), now)).toBe(20_000);
    expect(callTimeoutMs(60_000, new Date(now - 5_000), now)).toBe(1_000);
  });
});
