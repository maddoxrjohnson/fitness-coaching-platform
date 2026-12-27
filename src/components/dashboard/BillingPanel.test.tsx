import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FindState } from "@/app/app/billing-link-actions";
import type { BillingPanel as Panel } from "@/lib/billing/summary";

// All data here is made up.

// The actions are stand-ins: a static render never calls them.
vi.mock("@/app/app/billing-link-actions", () => ({ findStripeAction: vi.fn(), previewStripeLinkAction: vi.fn(), saveStripeLinkAction: vi.fn() }));
vi.mock("@/app/app/start-date-actions", () => ({ saveStartDateAction: vi.fn() }));

const { default: BillingPanel } = await import("./BillingPanel");
const { CustomerChoices, GuestChoices } = await import("./billing/StripeLinkFlow");

const ID = "00000000-0000-4000-8000-000000000001";

// Not the demo, unless a test says so: the demo has no Stripe and shows no Link button.
beforeEach(() => vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db"));
afterEach(() => vi.unstubAllEnvs());
const panel = (over: Partial<Panel> = {}): Panel => ({
  plan: null,
  paidThrough: null,
  state: { kind: "none" },
  payments: [],
  stripeUrl: null,
  price: null,
  stripeAction: "link",
  renewing: [],
  endedStage: null,
  start: null,
  ...over,
});
const render = (over: Partial<Panel> = {}) => renderToStaticMarkup(<BillingPanel clientId={ID} billing={panel(over)} />);
const priceRow = (html: string) => /<dt[^>]*>Price<\/dt><dd[^>]*>(.*?)<\/dd>/.exec(html)?.[1] ?? null;
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) => m[1]);

describe("the Billing panel", () => {
  it("shows for a client with nothing recorded, with no Price row and Link to Stripe", () => {
    const html = render();
    expect(html).toContain("Billing");
    expect(html).toContain("None recorded");
    expect(priceRow(html)).toBeNull();
    expect(buttons(html)).toEqual(["Link to Stripe"]);
  });

  it("says the price per month, every so many months, for a number of months, or as a one-off", () => {
    expect(priceRow(render({ price: { amountCents: 15000, currency: "USD", everyMonths: 1 } }))).toBe("$150 / month");
    expect(priceRow(render({ price: { amountCents: 42000, currency: "USD", everyMonths: 3 } }))).toBe("$420 every 3 months");
    expect(priceRow(render({ price: { amountCents: 25000, currency: "USD", months: 2 } }))).toBe("$250 for 2 months");
    expect(priceRow(render({ price: { amountCents: 12550, currency: "USD", months: 1 } }))).toBe("$125.50 for 1 month");
    expect(priceRow(render({ price: { amountCents: 25000, currency: "USD", months: null } }))).toBe("$250, one-off");
  });

  it("names the plan by whether and how often it renews, on each payment too", () => {
    const planRow = (html: string) => /<dt[^>]*>Plan<\/dt><dd[^>]*>(.*?)<\/dd>/.exec(html)?.[1];
    expect(planRow(render({ plan: "monthly", price: { amountCents: 42000, currency: "USD", everyMonths: 3 } }))).toBe("Every 3 months");
    expect(planRow(render({ plan: "monthly", price: { amountCents: 15000, currency: "USD", everyMonths: 1 } }))).toBe("Monthly");
    expect(planRow(render({ plan: "monthly" }))).toBe("Monthly");
    expect(planRow(render({ plan: "upfront", price: { amountCents: 42000, currency: "USD", months: 3 } }))).toBe("Paid once");
    const pay = (id: string, kind: "monthly" | "upfront", months: number | null) => ({ id, paidOn: "2026-12-21", kind, months, amountCents: 100, currency: "USD" });
    const list = render({ payments: [pay("a", "monthly", 6), pay("b", "monthly", null), pay("c", "upfront", 1)] });
    expect([...list.matchAll(/<span class="dash-muted">([^<]*)<\/span>/g)].map((m) => m[1])).toEqual(["Every 6 months", "Monthly", "Paid once"]);
  });

  it("lists the plans that still renew when the client pays for more than one, each linked to Stripe", () => {
    expect(render()).not.toContain("renew");
    const plan = (id: string, paidOn: string, shown: boolean, failing = false) => ({ id, paidOn, shown, failing, url: `https://dashboard.stripe.com/test/subscriptions/${id}` });
    const two = render({ renewing: [plan("sub_A", "2026-12-18", false), plan("sub_B", "2026-12-19", true)] });
    expect(two).toContain("Stripe renews 2 plans for this client.");
    expect(two).toContain('href="https://dashboard.stripe.com/test/subscriptions/sub_A"');
    expect(two.match(/\(shown above\)/g)).toHaveLength(1);
    expect(two).toContain("Cancel what they don");
    const behindUpfront = render({ plan: "upfront", renewing: [plan("sub_A", "2026-12-18", false)] });
    expect(behindUpfront).toContain("Stripe still renews a plan besides the one paid once.");
    expect(behindUpfront).toContain("Cancel what they don");
    // The duplicate was cancelled and one plan is left: never told to cancel that one too.
    const left = render({ plan: "monthly", renewing: [plan("sub_A", "2026-12-18", false)] });
    expect(left).toContain("They still have this plan");
    expect(left).not.toContain("Cancel what they don");
    expect(left).toContain("Nothing to do if they are keeping it.");
    // Never called fine while its payments fail.
    const failing = render({ plan: "monthly", renewing: [plan("sub_A", "2026-12-18", false, true)] });
    expect(failing).toContain("but its last renewal payment failed. Check it in Stripe.");
    expect(failing).not.toContain("Nothing to do");
  });

  it("says to cancel every plan that still renews once the client is at Lapsed or Archived", () => {
    const plan = (id: string, shown: boolean) => ({ id, paidOn: "2026-12-18", shown, failing: false, url: `https://dashboard.stripe.com/test/subscriptions/${id}` });
    const one = render({ plan: "monthly", endedStage: "archived", renewing: [plan("sub_A", true)] });
    expect(one).toContain("They are at Archived, but Stripe still renews their plan.");
    expect(one).toContain("Cancel it in Stripe, or they are charged again.");
    expect(one).toContain('href="https://dashboard.stripe.com/test/subscriptions/sub_A"');
    expect(one).not.toContain("Nothing to do");
    const two = render({ plan: "monthly", endedStage: "lapsed", renewing: [plan("sub_A", true), plan("sub_B", false)] });
    expect(two).toContain("They are at Lapsed, but Stripe still renews 2 plans for them.");
    expect(two).toContain("Cancel them in Stripe, or they are charged again.");
    expect(render({ endedStage: "archived" })).not.toContain("still renews");
  });

  it("has a start date field only for a sign-up that can have one, empty and with no date offered until one is saved", () => {
    expect(render()).not.toContain("Start date");
    const field = (html: string) => /<input[^>]*type="date"[^>]*>/.exec(html)?.[0];
    const empty = render({ start: { paidOn: "2026-12-22", startsOn: null, renewal: null } });
    expect(field(empty)).toBe('<input class="dash-input" type="date" name="startsOn" value=""/>');
    expect(empty).toContain("Until you enter a date, paid time counts from the day they paid, Dec 22, 2026. Nothing is sent to the client.");
    expect(empty).toContain("Save start date");
    expect(empty).not.toContain("next payment");
    const saved = render({ start: { paidOn: "2026-12-22", startsOn: "2027-01-04", renewal: "waiting" } });
    expect(field(saved)).toContain('value="2027-01-04"');
    expect(saved).toContain("Paid time counts from this date. Nothing is sent to the client.");
    expect(saved).toContain("next payment has not moved yet. It moves overnight.");
    expect(render({ start: { paidOn: "2026-12-22", startsOn: "2027-01-04", renewal: "moved" } })).toContain("next payment has moved to match.");
    const failing = render({ state: { kind: "payment_problem", retrying: true }, start: { paidOn: "2026-12-22", startsOn: "2027-01-04", renewal: "waiting" } });
    expect(failing).toContain("It moves the night after the failed payment is paid.");
  });

  it("offers no Stripe button in the demo, which has no Stripe behind it", () => {
    vi.stubEnv("DATABASE_URL", "");
    const html = render({ price: { amountCents: 15000, currency: "USD", everyMonths: 1 } });
    expect(buttons(html)).toEqual([]);
    expect(priceRow(html)).toBe("$150 / month");
  });

  it("offers Refresh from Stripe once linked", () => {
    expect(buttons(render({ stripeAction: "refresh", stripeUrl: "https://dashboard.stripe.com/test/customers/cus_Test1" }))).toEqual(["Refresh from Stripe"]);
  });
});

const found: Extract<FindState, { status: "done" }> = {
  status: "done",
  fixedCustomerId: null,
  goneCustomerId: null,
  searchedId: null,
  customers: [
    { id: "cus_A", name: "Casey Fixture", email: "casey@example.com", createdOn: "2026-11-21", paidInvoices: 2, oneOffs: 1, subscriptions: 1, linkedTo: null },
    { id: "cus_B", name: "Casey Fixture", email: null, createdOn: "2026-10-01", paidInvoices: 0, oneOffs: 0, subscriptions: 0, linkedTo: "Dana Other" },
  ],
  guestPayments: [
    { sessionId: "cs_test_1", email: "casey@example.com", paidOn: "2026-10-19", amountCents: 39000, currency: "USD", recorded: false, recordedElsewhere: false },
    { sessionId: "cs_test_2", email: "casey@example.com", paidOn: "2026-10-20", amountCents: 20000, currency: "USD", recorded: true, recordedElsewhere: false },
    { sessionId: "cs_test_3", email: "casey@example.com", paidOn: "2026-10-21", amountCents: 10000, currency: "USD", recorded: false, recordedElsewhere: true },
  ],
};
const inputs = (html: string) => [...html.matchAll(/<input[^>]*>/g)].map((m) => ({ checked: /\bchecked=""/.test(m[0]), disabled: /\bdisabled=""/.test(m[0]) }));

describe("choosing what is the client's", () => {
  it("lists No customer and each customer with its counts, a customer linked elsewhere disabled and named", () => {
    const html = renderToStaticMarkup(<CustomerChoices found={found} name="c" customerId="cus_A" busy={false} onPick={() => {}} />);
    expect(html).toContain("No customer (guest payments only)");
    expect(html).toContain("Made Nov 21, 2026; 2 paid invoices, 1 one-off payment, 1 subscription");
    expect(html).toContain("Linked to Dana Other");
    expect(inputs(html)).toEqual([
      { checked: false, disabled: false },
      { checked: true, disabled: false },
      { checked: false, disabled: true },
    ]);
  });

  it("never disables a choice while a request runs, so keyboard focus stays put", () => {
    const html = renderToStaticMarkup(<CustomerChoices found={found} name="c" customerId="cus_A" busy onPick={() => {}} />);
    expect(inputs(html).map((i) => i.disabled)).toEqual([false, false, true]);
    expect(html).toContain('aria-busy="true"');
    const guestsHtml = renderToStaticMarkup(<GuestChoices found={found} guests={[]} busy onToggle={() => {}} />);
    expect(inputs(guestsHtml).map((i) => i.disabled)).toEqual([false, true, true]);
  });

  it("keeps a linked client on its own customer", () => {
    const html = renderToStaticMarkup(<CustomerChoices found={{ ...found, fixedCustomerId: "cus_A", customers: [found.customers[0]] }} name="c" customerId="cus_A" busy={false} onPick={() => {}} />);
    expect(html).not.toContain("No customer");
    expect(html).toContain("Refresh reads it again");
    expect(inputs(html)).toEqual([{ checked: true, disabled: false }]);
  });

  it("says when the client's customer was deleted in Stripe, and offers the others and No customer", () => {
    const html = renderToStaticMarkup(<CustomerChoices found={{ ...found, goneCustomerId: "cus_Gone" }} name="c" customerId="cus_A" busy={false} onPick={() => {}} />);
    expect(html).toContain("Stripe customer was deleted in Stripe. Pick another customer to link instead");
    expect(html).not.toContain("Refresh reads it again");
    expect(html).toContain("No customer (guest payments only)");
    expect(inputs(html)).toEqual([
      { checked: false, disabled: false },
      { checked: true, disabled: false },
      { checked: false, disabled: true },
    ]);
  });

  it("lists guest payments, one already recorded or recorded for another client disabled and said so", () => {
    const html = renderToStaticMarkup(<GuestChoices found={found} guests={["cs_test_1"]} busy={false} onToggle={() => {}} />);
    expect(html).toContain("Oct 19, 2026, $390.00");
    expect(html).toContain("Already recorded");
    expect(html).toContain("Recorded for another client");
    expect(inputs(html)).toEqual([
      { checked: true, disabled: false },
      { checked: false, disabled: true },
      { checked: false, disabled: true },
    ]);
  });
});
