import { createHmac, scryptSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  base32Decode,
  base32Encode,
  createSessionToken,
  hashPassword,
  hotp,
  parsePasswordHash,
  SESSION_TTL_SECONDS,
  totpStep,
  verifyPassword,
  verifySessionToken,
  verifyTotp,
} from "./crypto";

const RFC_KEY = Buffer.from("12345678901234567890", "ascii");
const RFC_SECRET = base32Encode(RFC_KEY);

describe("TOTP", () => {
  // RFC 6238 appendix B, SHA1 column (8 digits).
  const vectors: [number, string][] = [
    [59, "94287082"],
    [1111111109, "07081804"],
    [1111111111, "14050471"],
    [1234567890, "89005924"],
    [2000000000, "69279037"],
    [20000000000, "65353130"],
  ];

  it("matches the RFC 6238 test vectors", () => {
    for (const [t, code] of vectors) expect(hotp(RFC_KEY, totpStep(t * 1000), 8)).toBe(code);
  });

  it("accepts the 6-digit form of each vector at its time", () => {
    for (const [t, code] of vectors) {
      expect(verifyTotp(RFC_SECRET, code.slice(-6), { now: t * 1000 })).toBe(totpStep(t * 1000));
    }
    expect(verifyTotp(RFC_SECRET, "287082", { now: 59_000 })).toBe(1);
  });

  it("round-trips base32 and rejects invalid characters", () => {
    expect(RFC_SECRET).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
    expect(base32Decode(RFC_SECRET)?.equals(RFC_KEY)).toBe(true);
    expect(base32Decode("gezd gnbv gy3t qojq gezd gnbv gy3t qojq====")?.equals(RFC_KEY)).toBe(true);
    expect(base32Decode("GEZD1")).toBeNull();
  });

  it("accepts one step either side and nothing further", () => {
    const now = 1111111109 * 1000;
    const step = totpStep(now);
    for (const s of [step - 1, step, step + 1]) expect(verifyTotp(RFC_SECRET, hotp(RFC_KEY, s), { now })).toBe(s);
    for (const s of [step - 2, step + 2]) expect(verifyTotp(RFC_SECRET, hotp(RFC_KEY, s), { now })).toBeNull();
  });

  it("rejects a code whose step was already accepted, and older steps", () => {
    const now = 1234567890 * 1000;
    const step = totpStep(now);
    const code = hotp(RFC_KEY, step);
    const accepted = verifyTotp(RFC_SECRET, code, { now });
    expect(accepted).toBe(step);
    expect(verifyTotp(RFC_SECRET, code, { now, lastStep: accepted! })).toBeNull();
    expect(verifyTotp(RFC_SECRET, hotp(RFC_KEY, step - 1), { now, lastStep: accepted! })).toBeNull();
    expect(verifyTotp(RFC_SECRET, hotp(RFC_KEY, step + 1), { now, lastStep: accepted! })).toBe(step + 1);
  });

  it("rejects malformed codes and secrets", () => {
    const now = 59_000;
    for (const code of ["", "28708", "2870822", "28708a", " 287082"]) {
      expect(verifyTotp(RFC_SECRET, code, { now })).toBeNull();
    }
    expect(verifyTotp("not base32!", "287082", { now })).toBeNull();
    expect(verifyTotp("", "287082", { now })).toBeNull();
  });
});

describe("password hashing", () => {
  it("verifies the right password and rejects a wrong one", async () => {
    const stored = await hashPassword("correct horse battery staple");
    expect(stored).toMatch(/^scrypt\$131072\$8\$1\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
    expect(await verifyPassword("correct horse battery staple", stored)).toBe(true);
    expect(await verifyPassword("correct horse battery stapl", stored)).toBe(false);
    expect(await verifyPassword("", stored)).toBe(false);
  });

  it("still verifies a hash made at the earlier N = 2^15, by the N stored in it", async () => {
    const salt = Buffer.from("0123456789abcdef");
    const key = scryptSync("an older password", salt, 64, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
    const stored = ["scrypt", 2 ** 15, 8, 1, salt.toString("base64"), key.toString("base64")].join("$");
    expect(parsePasswordHash(stored)?.N).toBe(2 ** 15);
    expect(await verifyPassword("an older password", stored)).toBe(true);
    expect(await verifyPassword("another password", stored)).toBe(false);
  });

  it("refuses parameters that would need more than 256 MiB, before running scrypt", async () => {
    const [, , , , salt, hash] = (await hashPassword("pw-for-bounds-test")).split("$");
    expect(parsePasswordHash(["scrypt", 2 ** 18, 8, 1, salt, hash].join("$"))?.N).toBe(2 ** 18);
    for (const [N, r] of [[2 ** 19, 8], [2 ** 20, 8], [2 ** 30, 1], [2 ** 18, 16]]) {
      const stored = ["scrypt", N, r, 1, salt, hash].join("$");
      expect(parsePasswordHash(stored)).toBeNull();
      expect(await verifyPassword("pw-for-bounds-test", stored)).toBe(false);
    }
  });

  it("salts each hash", async () => {
    expect(await hashPassword("same password")).not.toBe(await hashPassword("same password"));
  });

  it("treats malformed hashes as never matching", async () => {
    const good = await hashPassword("pw-for-format-test");
    const [, , , , salt, hash] = good.split("$");
    const bad = [
      "",
      "replace-me",
      `bcrypt$32768$8$1$${salt}$${hash}`,
      `scrypt$32768$8$1$${salt}`,
      `scrypt$1000$8$1$${salt}$${hash}`, // N not a power of two
      `scrypt$${2 ** 21}$8$1$${salt}$${hash}`, // N too large
      `scrypt$32768$0$1$${salt}$${hash}`,
      `scrypt$32768$8$99$${salt}$${hash}`,
      `scrypt$32768$8$1$!!!$${hash}`,
      `scrypt$32768$8$1$${salt}$${hash}$extra`,
      "scrypt$32768$8$1$$", // empty salt and hash
    ];
    for (const stored of bad) {
      expect(parsePasswordHash(stored)).toBeNull();
      expect(await verifyPassword("pw-for-format-test", stored)).toBe(false);
    }
  });
});

describe("session token", () => {
  const secret = "s".repeat(32);
  const now = Date.UTC(2026, 9, 26, 18, 0, 0);

  it("round-trips with a 12 hour lifetime", () => {
    const payload = verifySessionToken(createSessionToken(secret, now), secret, now);
    expect(payload).toEqual({ sub: "coach", iat: now / 1000, exp: now / 1000 + SESSION_TTL_SECONDS, ep: 0 });
    expect(verifySessionToken(createSessionToken(secret, now, 7), secret, now)?.ep).toBe(7);
  });

  it("reads a token made before epochs as epoch 0, and refuses a malformed epoch", () => {
    const signed = (payload: object) => {
      const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
      return `${body}.${createHmac("sha256", secret).update(body).digest("base64url")}`;
    };
    const base = { sub: "coach", iat: now / 1000, exp: now / 1000 + 60 };
    expect(verifySessionToken(signed(base), secret, now)?.ep).toBe(0);
    for (const ep of [-1, 1.5, "2", null]) expect(verifySessionToken(signed({ ...base, ep }), secret, now)).toBeNull();
  });

  it("rejects a tampered payload or signature", () => {
    const token = createSessionToken(secret, now);
    const [body, sig] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ sub: "coach", iat: 0, exp: 9e12 })).toString("base64url");
    expect(verifySessionToken(`${forged}.${sig}`, secret, now)).toBeNull();
    const flipped = sig.slice(0, -2) + (sig.at(-2) === "A" ? "B" : "A") + sig.at(-1);
    expect(verifySessionToken(`${body}.${flipped}`, secret, now)).toBeNull();
    for (const t of ["", body, `${body}.`, `.${sig}`, `${token}.x`]) expect(verifySessionToken(t, secret, now)).toBeNull();
  });

  it("rejects a token signed with another secret, and short secrets", () => {
    const token = createSessionToken(secret, now);
    expect(verifySessionToken(token, "t".repeat(32), now)).toBeNull();
    const short = "x".repeat(31);
    expect(verifySessionToken(createSessionToken(short, now), short, now)).toBeNull();
  });

  it("expires after 12 hours", () => {
    const token = createSessionToken(secret, now);
    expect(verifySessionToken(token, secret, now + (SESSION_TTL_SECONDS - 1) * 1000)).not.toBeNull();
    expect(verifySessionToken(token, secret, now + SESSION_TTL_SECONDS * 1000)).toBeNull();
  });
});
