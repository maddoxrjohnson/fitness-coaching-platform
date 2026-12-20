import { createHash, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { checkouts } from "../../db/schema";
import type { Db } from "../../db/types";

/**
 * The one-time token in a payer's /intake link: 32 random bytes, base64url. Only its SHA-256 is stored
 * (`checkouts.intake_token_hash`), so a database read never yields a working link. Stripe's session id is not used:
 * it shows in the URL of Stripe's own payment page before anyone has paid.
 */
export function newIntakeToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: hashToken(token) };
}

const hashToken = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");

/** 32 bytes in base64url, unpadded. */
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** The stored hash for a token from a link, or null when it cannot be one of ours. */
export function hashIntakeToken(token: unknown): string | null {
  return typeof token === "string" && TOKEN.test(token) ? hashToken(token) : null;
}

/**
 * The name a browser tab keeps this link's unsent answers under (src/components/intake/draft.ts), or null when the token
 * cannot be one of ours. Derived one way from the token, so neither the token nor its stored hash is left in the tab's storage.
 */
export function intakeDraftKey(token: unknown): string | null {
  return hashIntakeToken(token) ? `intake-${hashToken(`draft:${token}`).slice(0, 32)}` : null;
}

/**
 * A fresh link token for a checkout, replacing the stored hash so any older link stops working, and dated `now`, so it
 * has the full time before an unused link expires. Returns the token to show once, or null when the checkout is gone.
 * For the coach ("New intake link" when a payer closed the tab, or let the link expire).
 */
export async function mintIntakeToken(db: Db, checkoutId: string, now: Date = new Date()): Promise<string | null> {
  const { token, hash } = newIntakeToken();
  const updated = await db
    .update(checkouts)
    .set({ intakeTokenHash: hash, intakeTokenAt: now })
    .where(eq(checkouts.id, checkoutId))
    .returning({ id: checkouts.id });
  return updated.length ? token : null;
}
