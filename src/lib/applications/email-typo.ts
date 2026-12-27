import { EMAIL } from "./validate";

/** The big mail providers whose names are worth guessing at. Short ones (aol.com, me.com) are too close to real domains. */
const PROVIDERS = ["gmail.com", "yahoo.com", "hotmail.com", "outlook.com", "icloud.com"];

/** Real domains one slip away from a provider's. */
const REAL = new Set(["mail.com", "email.com", "ymail.com", "cloud.com"]);

/** Endings that do not exist, each a slip for .com. (.co, .cm and .om do exist, so they count only on a provider's name.) */
const NOT_COM = /\.(con|cmo|ocm|vom|xom|cpm|cim|comm|coom)$/;

/** Whether one letter added, dropped, changed or swapped with its neighbour turns `a` into `b`. */
function oneSlip(a: string, b: string): boolean {
  const shorter = Math.min(a.length, b.length);
  let start = 0;
  while (start < shorter && a[start] === b[start]) start++;
  let end = 0;
  while (end < shorter - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const x = a.slice(start, a.length - end);
  const y = b.slice(start, b.length - end);
  return (x.length <= 1 && y.length <= 1) || (x.length === 2 && y.length === 2 && x[0] === y[1] && x[1] === y[0]);
}

/**
 * The address probably meant by one with a common slip in its domain (gmial.con for gmail.com), or null. Only
 * ever a suggestion: a rare domain can look like a slip and be right.
 */
export function suggestedEmail(typed: string): string | null {
  const email = typed.trim();
  if (!EMAIL.test(email)) return null;
  const at = email.indexOf("@") + 1;
  const domain = email.slice(at).toLowerCase();
  const ended = domain.replace(NOT_COM, ".com");
  const meant = REAL.has(ended) ? ended : (PROVIDERS.find((p) => oneSlip(ended, p)) ?? ended);
  return meant === domain ? null : email.slice(0, at) + meant;
}

/** An address a form asked about instead of sending it, and when (ms). */
export type HeldEmail = { email: string; at: number };

/**
 * What a press of a form's send button does: `hold` an address that looks like a slip and ask, once per address; `send`
 * it on the next press, as it may be right; `ignore` a press within half a second of the hold, the second half of a
 * double press, made before the question could be read.
 */
export function pressSend(typed: string, held: HeldEmail | null, now: number): "send" | "hold" | "ignore" {
  if (suggestedEmail(typed) === null) return "send";
  if (held?.email !== typed) return "hold";
  return now - held.at < 500 ? "ignore" : "send";
}
