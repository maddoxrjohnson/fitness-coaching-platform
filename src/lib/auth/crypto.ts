import { createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from "node:crypto";

// Server-only primitives for coach sign-in: password hashing, TOTP (RFC 6238) and signed session tokens.
// Everything here is pure apart from the clock and randomness, which callers can pass in for tests.

/** Whether two secrets match. Compares hashes, so the check takes the same time whatever `given` holds, its length included. */
export function sameSecret(given: string, expected: string): boolean {
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

/* ---------- password (scrypt) ---------- */

/**
 * Stored as `scrypt$N$r$p$saltB64$hashB64`. New hashes use N = 2^17 (128 MiB at r = 8); a stored hash keeps its own
 * parameters, so one made at the earlier N = 2^15 still verifies until it is re-made.
 */
const SCRYPT = { N: 2 ** 17, r: 8, p: 1, keyLength: 64, saltLength: 16 };
// Upper bounds for parameters read back from a stored hash, so a malformed value cannot exhaust memory: scrypt needs
// about 128 * N * r bytes, held to 256 MiB here (twice what a new hash needs).
const MAX_N = 2 ** 18;
const MAX_R = 16;
const MAX_P = 4;
const MAX_MEMORY = 256 * 1024 * 1024;

type PasswordHash = { N: number; r: number; p: number; salt: Buffer; hash: Buffer };

function scryptAsync(password: string, salt: Buffer, keyLength: number, N: number, r: number, p: number) {
  // Node's default maxmem (32 MiB) is below what N = 2^17 needs, so it is set from the parameters, which are bounded.
  return new Promise<Buffer>((resolve, reject) =>
    scrypt(password, salt, keyLength, { N, r, p, maxmem: 256 * N * r + 1024 * 1024 }, (err, key) =>
      err ? reject(err) : resolve(key),
    ),
  );
}

export async function hashPassword(password: string): Promise<string> {
  const { N, r, p, keyLength, saltLength } = SCRYPT;
  const salt = randomBytes(saltLength);
  const hash = await scryptAsync(password, salt, keyLength, N, r, p);
  return ["scrypt", N, r, p, salt.toString("base64"), hash.toString("base64")].join("$");
}

const isPowerOfTwo = (n: number) => n > 1 && (n & (n - 1)) === 0;
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** Parses a stored hash, or returns null when it is not in the expected format. */
export function parsePasswordHash(stored: string): PasswordHash | null {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return null;
  const [N, r, p] = parts.slice(1, 4).map((s) => (/^\d+$/.test(s) ? Number(s) : NaN));
  if (!isPowerOfTwo(N) || N > MAX_N || !(r >= 1 && r <= MAX_R) || !(p >= 1 && p <= MAX_P)) return null;
  if (128 * N * r > MAX_MEMORY) return null;
  if (!B64.test(parts[4]) || !B64.test(parts[5])) return null;
  const salt = Buffer.from(parts[4], "base64");
  const hash = Buffer.from(parts[5], "base64");
  if (salt.length < 8 || hash.length < 16) return null;
  return { N, r, p, salt, hash };
}

/** True when the password matches the stored hash. A malformed hash never matches. */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parsed = parsePasswordHash(stored);
  if (!parsed) return false;
  const key = await scryptAsync(password, parsed.salt, parsed.hash.length, parsed.N, parsed.r, parsed.p);
  return timingSafeEqual(key, parsed.hash);
}

/* ---------- TOTP (RFC 6238: HMAC-SHA1, 30 s step) ---------- */

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const TOTP_STEP_SECONDS = 30;
const TOTP_DIGITS = 6;

export function base32Encode(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

/** Decodes base32 (case, spaces and padding ignored), or returns null on any other character. */
export function base32Decode(text: string): Buffer | null {
  const clean = text.replace(/[\s=]/g, "").toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const index = BASE32.indexOf(ch);
    if (index < 0) return null;
    value = ((value << 5) | index) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** HOTP (RFC 4226) for a counter, zero-padded to `digits`. */
export function hotp(key: Buffer, counter: number, digits = TOTP_DIGITS): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac("sha1", key).update(message).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const binary = mac.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** digits).padStart(digits, "0");
}

export const totpStep = (nowMs: number) => Math.floor(nowMs / 1000 / TOTP_STEP_SECONDS);

/**
 * Checks a 6-digit code against the current step and one step either side. Returns the matched step, or
 * null. Steps at or before `lastStep` are rejected so a code that was already accepted cannot be replayed.
 */
export function verifyTotp(
  secret: string,
  code: string,
  { now = Date.now(), lastStep = -1 }: { now?: number; lastStep?: number } = {},
): number | null {
  const key = base32Decode(secret);
  if (!key || key.length === 0 || !/^\d{6}$/.test(code)) return null;
  const given = Buffer.from(code);
  const current = totpStep(now);
  let matched: number | null = null;
  // Compare every candidate in constant time and without an early exit.
  for (const step of [current - 1, current, current + 1]) {
    if (timingSafeEqual(Buffer.from(hotp(key, step)), given) && step > lastStep && matched === null) matched = step;
  }
  return matched;
}

/* ---------- signed values (the session token, the "Connect Google" state) ---------- */

/** A body's signature: an HMAC-SHA256 under the session secret. A second use of the secret signs under its own label. */
type Sign = (body: string) => Buffer;

/** `base64url(JSON value).base64url(signature)`. */
export function signValue(value: unknown, sign: Sign): string {
  const body = Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${body}.${sign(body).toString("base64url")}`;
}

/** The value `signValue` signed, or null when the text is malformed or its signature wrong (compared in constant time). */
export function openSigned(text: string, sign: Sign): unknown {
  const parts = text.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const expected = sign(parts[0]);
  const given = Buffer.from(parts[1], "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    return JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

/* ---------- session token ---------- */

export const SESSION_TTL_SECONDS = 12 * 60 * 60;
export const MIN_SECRET_LENGTH = 32;

/**
 * `ep` is the session epoch the token was made under (session-epoch.ts): "Sign out everywhere" moves the stored one
 * on, which ends every token made before. A token made before epochs existed has none and counts as epoch 0.
 */
type SessionPayload = { sub: "coach"; iat: number; exp: number; ep: number };

const signWith = (secret: string): Sign => (body) => createHmac("sha256", secret).update(body).digest();

/** A signed payload, valid for 12 hours. */
export function createSessionToken(secret: string, now = Date.now(), epoch = 0): string {
  const iat = Math.floor(now / 1000);
  const payload: SessionPayload = { sub: "coach", iat, exp: iat + SESSION_TTL_SECONDS, ep: epoch };
  return signValue(payload, signWith(secret));
}

/**
 * Returns the payload when the signature is valid and the token has not expired, otherwise null. The epoch is not
 * compared here (that needs the database); callers that can reach it compare `ep` with the stored one.
 */
export function verifySessionToken(token: string, secret: string, now = Date.now()): SessionPayload | null {
  if (secret.length < MIN_SECRET_LENGTH) return null;
  const p = openSigned(token, signWith(secret)) as Partial<SessionPayload> | null;
  if (!p || p.sub !== "coach" || typeof p.iat !== "number" || typeof p.exp !== "number") return null;
  if (p.exp <= Math.floor(now / 1000)) return null;
  const ep = p.ep === undefined ? 0 : p.ep;
  if (!Number.isSafeInteger(ep) || ep < 0) return null;
  return { sub: "coach", iat: p.iat, exp: p.exp, ep };
}
