import { and, inArray, ne } from "drizzle-orm";
import type Stripe from "stripe";
import { clients, payments } from "../../db/schema";
import type { Db } from "../../db/types";
import { type CoachStripe, LinkError, isGuestPaid, keptAmount, paidAtOf, readStripeHistory } from "./link-history";
import { idOf } from "./stripe-objects";

const CUSTOMER_ID = /^cus_[A-Za-z0-9]+$/;

type FoundCustomer = {
  id: string;
  name: string | null;
  email: string | null;
  created: Date;
  paidInvoices: number;
  oneOffs: number;
  subscriptions: number;
  /** The other client this customer is linked to, or null. */
  linkedTo: { clientId: string; name: string } | null;
};

type GuestPayment = {
  sessionId: string;
  paymentIntentId: string;
  email: string | null;
  paidAt: Date;
  /** The amount kept: net of any partial refund. */
  amountCents: number;
  currency: string;
  /** Already recorded for this client (linked before, or by the webhook). */
  recorded: boolean;
  /** Already recorded for another client, or kept unlinked for a deleted person; a link with it is refused. */
  recordedElsewhere: boolean;
};

type StripeMatches = { customers: FoundCustomer[]; guestPayments: GuestPayment[] };

/** An email as stored and in lower case: Stripe matches emails case-sensitively, and payers type either. */
const emailForms = (email: string) => [...new Set([email, email.toLowerCase()])];

/**
 * What in Stripe may be this client's: customers with the client's email or exactly their name, the customer already
 * linked (skipped when Stripe no longer has it), and a pasted customer id (the coach's fallback when the search misses; the page also passes the customer the
 * coach picked here, so guest payments made under that customer's email are found too). Guest payments are paid
 * sessions with no customer, not fully refunded, whose payer typed the client's email or one of those customers'
 * emails. Each customer carries counts of what a link would record and the other client it is already linked to, if
 * any.
 */
export async function findStripeMatches(
  db: Db,
  stripe: CoachStripe,
  client: { id: string; email: string | null; displayName: string; stripeCustomerId: string | null },
  pastedId?: string,
): Promise<StripeMatches> {
  const pasted = pastedId?.trim() || null;
  if (pasted && !CUSTOMER_ID.test(pasted)) throw new LinkError("That isn't a Stripe customer id. It starts with cus_.");
  const found = new Map<string, Stripe.Customer>();
  const add = (list: Stripe.Customer[]) => list.forEach((c) => found.set(c.id, c));
  const email = client.email?.trim() || null;
  const name = client.displayName.trim();
  const [byEmail, byName] = await Promise.all([
    email ? Promise.all(emailForms(email).map((e) => stripe.customersByEmail(e))).then((l) => l.flat()) : [],
    name ? stripe.customersByName(name) : [],
  ]);
  add(byEmail);
  add(byName);
  const emails = new Set<string>(email ? emailForms(email) : []);
  for (const id of [client.stripeCustomerId, pasted]) {
    if (!id) continue;
    const c = found.get(id) ?? (await stripe.retrieveCustomer(id));
    if (!c) {
      if (id === pasted) throw new LinkError("No Stripe customer has that id.");
      continue;
    }
    found.set(c.id, c);
    if (c.email) emailForms(c.email).forEach((e) => emails.add(e));
  }

  const ids = [...found.keys()];
  const linked =
    ids.length === 0
      ? []
      : await db
          .select({ id: clients.id, name: clients.displayName, customer: clients.stripeCustomerId })
          .from(clients)
          .where(and(inArray(clients.stripeCustomerId, ids), ne(clients.id, client.id)));
  const customers: FoundCustomer[] = [];
  for (const c of found.values()) {
    const h = await readStripeHistory(stripe, { customerId: c.id, guestSessionIds: [] });
    const other = linked.find((l) => l.customer === c.id);
    customers.push({
      id: c.id,
      name: c.name ?? null,
      email: c.email ?? null,
      created: new Date(c.created * 1000),
      paidInvoices: h.invoices.length,
      oneOffs: h.oneOffs.length,
      subscriptions: h.subscriptions.length,
      linkedTo: other ? { clientId: other.id, name: other.name } : null,
    });
  }
  customers.sort((a, b) => a.created.getTime() - b.created.getTime());

  const sessions = new Map<string, Stripe.Checkout.Session>();
  for (const e of emails) for (const s of await stripe.completeSessionsByEmail(e)) if (isGuestPaid(s)) sessions.set(s.id, s);
  const piIds = [...sessions.values()].map((s) => idOf(s.payment_intent)!);
  const owners = new Map(
    piIds.length === 0
      ? []
      : (await db.select({ id: payments.stripeObjectId, clientId: payments.clientId }).from(payments).where(inArray(payments.stripeObjectId, piIds))).map((r) => [r.id, r.clientId]),
  );
  const guestPayments: GuestPayment[] = [];
  for (const s of sessions.values()) {
    const piId = idOf(s.payment_intent)!;
    const pi = await stripe.retrievePaymentIntent(piId);
    const kept = pi ? keptAmount(pi) : null;
    if (!pi || kept === null) continue;
    const owner = owners.get(piId);
    guestPayments.push({
      sessionId: s.id,
      paymentIntentId: piId,
      email: s.customer_details?.email ?? null,
      paidAt: paidAtOf(pi),
      amountCents: kept,
      currency: pi.currency.toUpperCase(),
      recorded: owner === client.id,
      recordedElsewhere: owner !== undefined && owner !== client.id,
    });
  }
  guestPayments.sort((a, b) => a.paidAt.getTime() - b.paidAt.getTime());
  return { customers, guestPayments };
}
