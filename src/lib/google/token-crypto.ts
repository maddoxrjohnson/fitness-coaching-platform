import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { Env } from "./env";

/**
 * The stored Google refresh token, sealed with AES-256-GCM under GOOGLE_TOKEN_KEY (32 random bytes, base64). Each seal
 * has its own random 12-byte IV, and a fixed label is bound in as associated data so the box cannot be used elsewhere.
 * Errors never quote the key or the token.
 */

export type SealedToken = { iv: string; tag: string; ct: string };

const AAD = Buffer.from("coach-platform google_oauth v1");

/** The key from GOOGLE_TOKEN_KEY; throws (naming the variable only) when it is unset or not 32 bytes of base64. */
export function tokenKey(env: Env = process.env): Buffer {
  const raw = env.GOOGLE_TOKEN_KEY?.trim() ?? "";
  if (!raw) throw new Error("GOOGLE_TOKEN_KEY is not set; Google cannot be used until it is.");
  const key = /^[A-Za-z0-9+/]+={0,2}$/.test(raw) ? Buffer.from(raw, "base64") : Buffer.alloc(0);
  if (key.length !== 32) throw new Error("GOOGLE_TOKEN_KEY must be 32 random bytes in base64 (make one with: openssl rand -base64 32).");
  return key;
}

export function sealToken(token: string, key: Buffer): SealedToken {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(AAD);
  const ct = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return { iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), ct: ct.toString("base64") };
}

/** Opens a sealed token; throws one fixed message when the box is malformed, altered or sealed under another key. */
export function openToken(box: unknown, key: Buffer): string {
  const b = box as Partial<SealedToken> | null;
  try {
    if (!b || typeof b.iv !== "string" || typeof b.tag !== "string" || typeof b.ct !== "string") throw new Error();
    const iv = Buffer.from(b.iv, "base64");
    const tag = Buffer.from(b.tag, "base64");
    if (iv.length !== 12 || tag.length !== 16) throw new Error();
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(AAD);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(Buffer.from(b.ct, "base64")), decipher.final()]).toString("utf8");
  } catch {
    throw new Error("The stored Google token could not be decrypted (GOOGLE_TOKEN_KEY may have changed). Reconnect Google on Settings.");
  }
}
