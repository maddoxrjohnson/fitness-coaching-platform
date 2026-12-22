import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PRICING } from "@/lib/site/pricing";

let full = false;
let saved = PRICING;
let unreadable = false;
let pricingFails = false;
let capacityFails = false;
let noDb = false;
const lives: unknown[] = [];
// cacheLife only works inside Next; here the cached read runs every time, and the lifetimes it asks for are kept.
vi.mock("next/cache", () => ({ cacheLife: (p: unknown) => void lives.push(p) }));
vi.mock("@/db/client", () => ({
  getDb: async () => {
    if (noDb) throw new Error("DATABASE_URL is not set, and SITE_ONLY=1 never uses the demo database");
    return {};
  },
}));
vi.mock("@/lib/site/pricing-store", () => ({
  getPricing: async () => {
    if (unreadable || pricingFails) throw new Error("permission denied for function site_pricing");
    return saved;
  },
}));
vi.mock("@/lib/site/capacity-store", () => ({
  readSiteFull: async () => {
    if (unreadable || capacityFails) throw new Error("permission denied for function site_capacity");
    return full;
  },
}));

const { default: PricingSection } = await import("./PricingSection");
const render = async () => renderToStaticMarkup(await PricingSection());

beforeEach(() => {
  full = false;
  saved = PRICING;
  unreadable = false;
  pricingFails = false;
  capacityFails = false;
  noDb = false;
  lives.length = 0;
});

describe("the home page's pricing section", () => {
  it("prints a receipt for each term with its price, the Best value flag and the checkout link", async () => {
    const h = await render();
    expect(h).toContain('id="pricing"');
    for (const name of ["1 month", "3 months", "6 months"]) expect(h).toContain(`<h3>${name}</h3>`);
    for (const price of ["$150", "$140", "$125"]) expect(h).toContain(`<span class="pr-num">${price}</span>`);
    expect(h.match(/> \/ month</g)).toHaveLength(3);
    // True for a plan that renews and for one paid once.
    expect(h).toContain("Billed one month at a time.</p>");
    expect(h).toContain("Billed as $420 for 3 months.</p>");
    expect(h).toContain("Billed as $750 for 6 months.</p>");
    expect(h).not.toContain("You save");
    // The headline is just "Pricing", with no label above it.
    expect(h).toMatch(/<h2 [^>]*>(<[^>]+>)*Pricing(<[^>]+>)*<\/h2>/);
    expect(h).not.toContain('class="eyebrow"');
    // One flag, on the longest term.
    expect(h.match(/Best value/g)).toHaveLength(1);
    expect(h).toContain('<h3>6 months</h3><span class="flag surface-panel">Best value</span>');
    // All three are filled with an arrow: near-black, and felt green for the longest term.
    expect(h).toMatch(/class="btn btn-p" href="\/checkout\?months=1">Choose 1 month<span class="arw"/);
    expect(h).toMatch(/class="btn btn-p" href="\/checkout\?months=3">Choose 3 months<span class="arw"/);
    expect(h).toMatch(/class="btn btn-s" href="\/checkout\?months=6">Choose 6 months<span class="arw"/);
    expect(h.match(/class="arw"/g)).toHaveLength(3);
    expect(h).not.toContain("aria-label=");
    expect(h).toContain("Renew automatically or pay once: you choose at checkout. Cancel anytime. You won&#x27;t be charged again, and your coaching runs to the end of the term you&#x27;ve paid for.</p>");
    expect(h).toContain('<p class="sr-only" id="included-heading">Every plan includes</p>');
    expect(h).toContain('aria-labelledby="included-heading"');
    expect(h).toContain("Full refund if I can&#x27;t take you on");
    expect(h).not.toContain("waitlist");
    expect(h).toContain('<p class="price-call">Not sure yet? <a class="text-link" href="/ask?call=1">Request a free <span class="whitespace-nowrap">15-minute call.</span></a></p>');
  });

  it("while the spots are full, every button joins the waitlist and says which term it is for", async () => {
    full = true;
    const h = await render();
    expect(h).toContain("My spots are full right now.");
    expect(h.match(/>Join the waitlist</g)).toHaveLength(3);
    // The same checkout links: checkout checks again on the server. Each button keeps its colour and arrow.
    expect(h).toMatch(/class="btn btn-p" aria-label="Join the waitlist, 1 month" href="\/checkout\?months=1">Join the waitlist<span class="arw"/);
    expect(h).toMatch(/class="btn btn-p" aria-label="Join the waitlist, 3 months" href="\/checkout\?months=3">Join the waitlist<span class="arw"/);
    expect(h).toMatch(/class="btn btn-s" aria-label="Join the waitlist, 6 months" href="\/checkout\?months=6">Join the waitlist<span class="arw"/);
    expect(h).not.toContain(">Choose ");
    // A call can still lead to the waitlist.
    expect(h).toContain('href="/ask?call=1"');
  });

  it("drops the Best value flag when 6 months costs no less per month", async () => {
    saved = { ...PRICING, perMonth: { 1: 150, 3: 150, 6: 150 } };
    expect(await render()).not.toContain("Best value");
  });

  it("shows the saved prices, and the built-in ones in the normal view when the database cannot be read", async () => {
    saved = { ...PRICING, perMonth: { ...PRICING.perMonth, 1: 200 } };
    expect(await render()).toContain('<span class="pr-num">$200</span>');
    full = true;
    unreadable = true;
    const h = await render();
    expect(h).toContain('<span class="pr-num">$150</span>');
    expect(h).toContain('<span class="pr-num">$125</span>');
    expect(h).toMatch(/>Choose 1 month</);
    expect(h).not.toContain("waitlist");
  });

  it("keeps the other read when only one fails, and uses the built-in view when there is no database at all", async () => {
    full = true;
    pricingFails = true;
    let h = await render();
    expect(h).toContain('<span class="pr-num">$150</span>');
    expect(h).toContain("My spots are full right now.");

    pricingFails = false;
    capacityFails = true;
    saved = { ...PRICING, perMonth: { ...PRICING.perMonth, 1: 200 } };
    h = await render();
    expect(h).toContain('<span class="pr-num">$200</span>');
    expect(h).not.toContain("waitlist");

    capacityFails = false;
    noDb = true;
    h = await render();
    expect(h).toContain('<span class="pr-num">$150</span>');
    expect(h).not.toContain("waitlist");
  });

  it("keeps a fallback for seconds, and the saved prices for the minutes profile", async () => {
    await render();
    expect(lives.at(-1)).toBe("minutes");
    unreadable = true;
    await render();
    expect(lives.at(-1)).toEqual({ stale: 300, revalidate: 5, expire: 300 });
  });
});
