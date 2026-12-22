import { sameSecret } from "./auth/crypto";

/** A shorter CRON_SECRET counts as unset, so a weak value never opens a cron route. */
const MIN_CRON_SECRET = 16;

/** What a cron route checks before it does anything. */
export type CronRequest = {
  /** CRON_SECRET; unset or shorter than MIN_CRON_SECRET turns the route off. */
  secret: string | undefined;
  /** The request's Authorization header; the scheduler sends `Bearer <CRON_SECRET>`. */
  authorization: string | null;
};

/** Every cron answer's headers. */
export const NO_STORE = { "cache-control": "no-store" };

/**
 * The refusal of a cron request, or null when it may run: 404 where the route is `off` (the demo, the other hosted copy)
 * or has no usable secret, 401 on a missing or wrong Authorization header.
 */
export function refuseCron({ secret, authorization }: CronRequest, off: boolean): Response | null {
  if (!secret || secret.length < MIN_CRON_SECRET || off) return new Response("Not found", { status: 404, headers: NO_STORE });
  if (!sameSecret(authorization ?? "", `Bearer ${secret}`)) return new Response("Unauthorized", { status: 401, headers: NO_STORE });
  return null;
}
