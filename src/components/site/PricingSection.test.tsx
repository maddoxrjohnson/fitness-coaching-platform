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
  it("prints both receipts with their prices, the Best value flag and the checkout links", async () => {
    const h = await render();
    expect(h).toContain('id="pricing"');
    expect(h).toContain(">Month to month</h3>");
    expect(h).toContain(">3 months or more</h3>");
    expect(h).toContain('<span class="pr-num">$150</span>');
    expect(h).toContain('<span class="pr-num">$125</span>');
    expect(h).toContain("Paid upfront, from $375 for 3 months.</p>");
    expect(h).not.toContain("You save");
    // The headline is just "Pricing", with no label above it.
    expect(h).toMatch(/<h2 [^>]*>(<[^>]+>)*Pricing(<[^>]+>)*<\/h2>/);
    expect(h).not.toContain('class="eyebrow"');
    expect(h).not.toContain("Two ways to pay");
    expect(h).toContain('<span class="flag surface-panel">Best value</span>');
    // All three are filled with an arrow: near-black for monthly and the shorter length, felt green for the longer one.
    expect(h).toMatch(/class="btn btn-p" href="\/checkout\?plan=monthly&amp;months=1">Start monthly<span class="arw"/);
    expect(h).toMatch(/class="btn btn-p" href="\/checkout\?plan=upfront&amp;months=3">Pay 3 months<span class="arw"/);
    expect(h).toMatch(/class="btn btn-s" href="\/checkout\?plan=upfront&amp;months=6">Pay 6 months<span class="arw"/);
    expect(h.match(/class="arw"/g)).toHaveLength(3);
    expect(h).not.toContain("aria-label=");
    expect(h).toContain('<p class="sr-only" id="included-heading">Both plans include</p>');
    expect(h).toContain('aria-labelledby="included-heading"');
    expect(h).toContain("Full refund if I can&#x27;t take you on");
    expect(h).not.toContain("Pay now to start.");
    expect(h).not.toContain("waitlist");
  });

  it("while the spots are full, every button joins the waitlist and says which length it is for", async () => {
    full = true;
    const h = await render();
    expect(h).toContain("My spots are full right now.");
    expect(h.match(/>Join the waitlist</g)).toHaveLength(3);
    expect(h).toContain('aria-label="Join the waitlist, 3 months"');
    expect(h).toContain('aria-label="Join the waitlist, 6 months"');
    // The same checkout links: checkout checks again on the server.
    expect(h).toContain('href="/checkout?plan=monthly&amp;months=1"');
    expect(h).toContain('href="/checkout?plan=upfront&amp;months=6"');
    // Each button keeps its colour and arrow: the 6-month one stays green.
    expect(h).toMatch(/class="btn btn-p" href="\/checkout\?plan=monthly&amp;months=1">Join the waitlist<span class="arw"/);
    expect(h).toMatch(/class="btn btn-p" aria-label="Join the waitlist, 3 months" href="\/checkout\?plan=upfront&amp;months=3">Join the waitlist<span class="arw"/);
    expect(h).toMatch(/class="btn btn-s" aria-label="Join the waitlist, 6 months" href="\/checkout\?plan=upfront&amp;months=6">Join the waitlist<span class="arw"/);
    expect(h).not.toContain(">Start monthly<");
    expect(h).not.toContain("Pay now to start.");
    expect(h).toContain('<p class="sr-only" id="included-heading">Both plans include</p>');
  });

  it("shows the saved prices, and the built-in ones in the normal view when the database cannot be read", async () => {
    saved = { ...PRICING, monthly: { perMonth: 200 } };
    expect(await render()).toContain('<span class="pr-num">$200</span>');
    full = true;
    unreadable = true;
    const h = await render();
    expect(h).toContain('<span class="pr-num">$150</span>');
    expect(h).toContain('<span class="pr-num">$125</span>');
    expect(h).toMatch(/>Start monthly</);
    expect(h).not.toContain("waitlist");
    expect(h).not.toContain("Pay now to start.");
  });

  it("keeps the other read when only one fails, and uses the built-in view when there is no database at all", async () => {
    full = true;
    pricingFails = true;
    let h = await render();
    expect(h).toContain('<span class="pr-num">$150</span>');
    expect(h).toContain("My spots are full right now.");

    pricingFails = false;
    capacityFails = true;
    saved = { ...PRICING, monthly: { perMonth: 200 } };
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
