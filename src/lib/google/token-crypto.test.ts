import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { openToken, sealToken, tokenKey } from "./token-crypto";

// Made-up tokens and keys only.
const KEY_B64 = randomBytes(32).toString("base64");
const key = tokenKey({ GOOGLE_TOKEN_KEY: KEY_B64 });
const TOKEN = "1//fake-refresh-token-0000000000";

describe("token crypto", () => {
  it("round-trips, with a fresh IV each time", () => {
    const a = sealToken(TOKEN, key);
    const b = sealToken(TOKEN, key);
    expect(openToken(a, key)).toBe(TOKEN);
    expect(a.iv).not.toBe(b.iv);
    expect(a.ct).not.toContain(TOKEN);
    expect(Buffer.from(a.iv, "base64")).toHaveLength(12);
  });

  it("refuses an altered box or another key, with one message that quotes nothing", () => {
    const box = sealToken(TOKEN, key);
    const ct = Buffer.from(box.ct, "base64");
    ct[0] ^= 1;
    const other = randomBytes(32);
    for (const bad of [{ ...box, ct: ct.toString("base64") }, { ...box, tag: Buffer.alloc(16).toString("base64") }, { ...box, iv: "AAAA" }, null, "x"]) {
      expect(() => openToken(bad, key)).toThrow(/could not be decrypted/);
    }
    const err = (() => {
      try {
        openToken(box, other);
      } catch (e) {
        return e as Error;
      }
    })();
    expect(err?.message).toMatch(/could not be decrypted/);
    expect(err?.message).not.toContain(TOKEN);
    expect(err?.message).not.toContain(KEY_B64);
  });

  it("needs exactly 32 bytes of base64, and never quotes the value", () => {
    expect(() => tokenKey({})).toThrow(/GOOGLE_TOKEN_KEY is not set/);
    for (const bad of [randomBytes(16).toString("base64"), randomBytes(33).toString("base64"), "not base64 at all!!", "short-secret-value"]) {
      const err = (() => {
        try {
          tokenKey({ GOOGLE_TOKEN_KEY: bad });
        } catch (e) {
          return e as Error;
        }
      })();
      expect(err?.message).toMatch(/must be 32 random bytes/);
      expect(err?.message).not.toContain(bad);
    }
    expect(tokenKey({ GOOGLE_TOKEN_KEY: ` ${KEY_B64}\n` })).toHaveLength(32);
  });
});
