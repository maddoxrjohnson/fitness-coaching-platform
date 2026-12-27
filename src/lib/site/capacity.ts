/** The most clients the max can be set to on the Pricing page. */
const MAX_CLIENTS_LIMIT = 200;

/** How long an "Offer a spot" pay link lives, as site_capacity (drizzle/0033_offer_spot.sql) counts a live offer. */
export const OFFER_TTL_MS = 14 * 86_400_000;

type MaxClientsResult = { ok: true; value: number | null } | { ok: false; error: string };

/** A whole number from 1 to MAX_CLIENTS_LIMIT, or empty for no limit. */
export function validateMaxClients(raw: unknown): MaxClientsResult {
  const t = typeof raw === "string" ? raw.trim() : "";
  if (t === "") return { ok: true, value: null };
  const n = /^\d{1,3}$/.test(t) ? Number(t) : NaN;
  if (!(n >= 1 && n <= MAX_CLIENTS_LIMIT)) return { ok: false, error: `Enter a whole number from 1 to ${MAX_CLIENTS_LIMIT}, or leave it empty for no limit.` };
  return { ok: true, value: n };
}

/** The Questions page's spots counts, as site_capacity counts them. */
export type CapacityStatus = {
  /** The saved max, or null for no limit. */
  max: number | null;
  /** Clients at paid, plan in progress or active, and payers whose bank payment is settling who are not one of them. */
  taken: number;
  /** Waitlist entries with a live offer, or paying through one (a Stripe page made; a settling bank payment counts in `taken`). */
  offered: number;
  /** Waitlist entries with their intake in and no live offer. */
  waiting: number;
  /** Whether new sign-ups join the waitlist now (site_capacity); null when it could not be read. */
  full: boolean | null;
};

/**
 * The status line, for example "Spots: 5 of 6 taken, 1 offered, 3 waiting. New sign-ups join the waitlist." With more clients
 * than the max (it was lowered below them), "Spots: 12 taken, 11 over the max of 1, ..." rather than "12 of 1 taken".
 */
export function capacityLine(s: CapacityStatus): string {
  const taken = s.max === null ? `${s.taken} taken` : s.taken > s.max ? `${s.taken} taken, ${s.taken - s.max} over the max of ${s.max}` : `${s.taken} of ${s.max} taken`;
  const counts = `${taken}, ${s.offered} offered, ${s.waiting} waiting.`;
  if (s.max === null) return `Spots: ${counts} No limit set.`;
  return `Spots: ${counts} ${s.full === null ? "Could not check whether new sign-ups can pay" : s.full ? "New sign-ups join the waitlist" : "New sign-ups can pay"}.`;
}
