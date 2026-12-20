import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FindState } from "@/app/app/billing-link-actions";
import type { BillingPanel as Panel } from "@/lib/billing/summary";

// All data here is made up.

// The actions are stand-ins: a static render never calls them.
vi.mock("@/app/app/billing-link-actions", () => ({ findStripeAction: vi.fn(), previewStripeLinkAction: vi.fn(), saveStripeLinkAction: vi.fn() }));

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

  it("says the price per month, for a number of months, or as a one-off", () => {
    expect(priceRow(render({ price: { amountCents: 15000, currency: "USD", per: "month" } }))).toBe("$150 / month");
    expect(priceRow(render({ price: { amountCents: 25000, currency: "USD", months: 2 } }))).toBe("$250 for 2 months");
    expect(priceRow(render({ price: { amountCents: 12550, currency: "USD", months: 1 } }))).toBe("$125.50 for 1 month");
    expect(priceRow(render({ price: { amountCents: 25000, currency: "USD", months: null } }))).toBe("$250, one-off");
  });

  it("lists the plans that still renew when the client pays for more than one, each linked to Stripe", () => {
    expect(render()).not.toContain("renew");
    const plan = (id: string, paidOn: string, shown: boolean, failing = false) => ({ id, paidOn, shown, failing, url: `https://dashboard.stripe.com/test/subscriptions/${id}` });
    const two = render({ renewing: [plan("sub_A", "2026-12-18", false), plan("sub_B", "2026-12-19", true)] });
    expect(two).toContain("Stripe renews 2 monthly plans for this client.");
    expect(two).toContain('href="https://dashboard.stripe.com/test/subscriptions/sub_A"');
    expect(two.match(/\(shown above\)/g)).toHaveLength(1);
    expect(two).toContain("Cancel what they don");
    const behindUpfront = render({ plan: "upfront", renewing: [plan("sub_A", "2026-12-18", false)] });
    expect(behindUpfront).toContain("Stripe still renews a monthly plan besides the upfront one.");
    expect(behindUpfront).toContain("Cancel what they don");
    // The duplicate was cancelled and one plan is left: never told to cancel that one too.
    const left = render({ plan: "monthly", renewing: [plan("sub_A", "2026-12-18", false)] });
    expect(left).toContain("They still have this monthly plan");
    expect(left).not.toContain("Cancel what they don");
    expect(left).toContain("Nothing to do if they are keeping it.");
    // Never called fine while its payments fail.
    const failing = render({ plan: "monthly", renewing: [plan("sub_A", "2026-12-18", false, true)] });
    expect(failing).toContain("but its last renewal payment failed. Check it in Stripe.");
    expect(failing).not.toContain("Nothing to do");
  });

  it("offers no Stripe button in the demo, which has no Stripe behind it", () => {
    vi.stubEnv("DATABASE_URL", "");
    const html = render({ price: { amountCents: 15000, currency: "USD", per: "month" } });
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
