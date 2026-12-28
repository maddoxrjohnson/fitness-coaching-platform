import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PRICING } from "@/lib/site/pricing";

let saved = PRICING;
let unreadable = false;
let capacityReads = 0;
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
    if (unreadable) throw new Error("permission denied for function site_pricing");
    return saved;
  },
}));
vi.mock("@/lib/site/capacity-store", () => ({
  readSiteFull: async () => {
    capacityReads++;
    return true;
  },
}));

const { default: PricingSection } = await import("./PricingSection");
const render = async () => renderToStaticMarkup(await PricingSection());

beforeEach(() => {
  saved = PRICING;
  unreadable = false;
  capacityReads = 0;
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
    // The longer terms say what they save against the 1 month price.
    expect(h).toContain('Billed as $420 for 3 months.<b class="save"> You save $30.</b></p>');
    expect(h).toContain('Billed as $750 for 6 months.<b class="save"> You save $150.</b></p>');
    expect(h.match(/You save/g)).toHaveLength(2);
    // The headline is just "Pricing", with no label above it.
    expect(h).toMatch(/<h2 [^>]*>(<[^>]+>)*Pricing(<[^>]+>)*<\/h2>/);
    expect(h).not.toContain('class="eyebrow"');
    // One flag, on the longest term.
    expect(h.match(/Best value/g)).toHaveLength(1);
    expect(h).toContain('<h3>6 months</h3><span class="flag surface-panel">Best value</span>');
    // All three are filled with an arrow: near-black, felt green, and red for the longest term.
    expect(h).toMatch(/class="btn btn-p" href="\/checkout\?months=1">Choose 1 month<span class="arw"/);
    expect(h).toMatch(/class="btn btn-s" href="\/checkout\?months=3">Choose 3 months<span class="arw"/);
    expect(h).toMatch(/class="btn btn-red" href="\/checkout\?months=6">Choose 6 months<span class="arw"/);
    expect(h.match(/class="arw"/g)).toHaveLength(3);
    expect(h).not.toContain("aria-label=");
    expect(h).toContain("Renew automatically or pay once. Each term is paid up front. Stop renewing anytime, and your coaching runs to the end of the term you&#x27;ve paid for.</p>");
    // What is included comes under the prices, before the free call.
    expect(h).toContain('<h3 class="gets-h" id="included-heading">Every plan includes</h3>');
    const list = h.match(/<ul class="incl" role="list" aria-labelledby="included-heading">(.*?)<\/ul>/)?.[1] ?? "";
    expect([...list.matchAll(/<\/svg>([^<]*)<\/li>/g)].map((m) => m[1])).toEqual([
      "Custom training program",
      "Custom meal plan",
      "Cardio and step targets",
      "Form checks",
      "Supplementation guidance",
      "Weekly check-ins",
      "Plan changes by hand",
      "Direct line on WhatsApp",
    ]);
    expect(h.indexOf('class="incl"')).toBeGreaterThan(h.indexOf(">Choose 6 months<"));
    expect(h.indexOf('class="incl"')).toBeLessThan(h.indexOf('class="price-call"'));
    // What happens after paying, ending with the refund. No promised time.
    const after = h.slice(h.indexOf('<div class="after">'));
    expect([...after.matchAll(/<li><b>([^<]*)<\/b>/g)].map((m) => m[1])).toEqual(["You fill in a form", "I message you on WhatsApp", "I write your plan", "You check in every week"]);
    expect(after).toContain("<span>As soon as I can.</span>");
    expect(after).toMatch(/<p class="promise"><svg.*?<\/svg>Full refund if I can&#x27;t take you on\.<\/p>/);
    expect(h).not.toContain("waitlist");
    expect(h).toMatch(/<div class="price-call"><p><b>Not sure yet\?<\/b> Talk to me first\. It&#x27;s free\.<\/p><a class="btn" href="\/ask\?call=1">Request a 15-minute call<\/a><\/div>/);
  });

  it("shows the same buttons while the spots are full", async () => {
    const h = await render();
    expect(h).not.toMatch(/waitlist|spots/i);
    expect(h.match(/>Choose (1 month|3 months|6 months)</g)).toHaveLength(3);
    expect(h).toContain("After you pay");
    expect(capacityReads).toBe(0);
  });

  it("drops the Best value flag and the savings when a longer term costs no less per month", async () => {
    saved = { ...PRICING, perMonth: { 1: 150, 3: 150, 6: 150 } };
    const h = await render();
    expect(h).not.toContain("Best value");
    expect(h).not.toContain("You save");
  });

  it("shows the saved prices, and the built-in ones when the database cannot be read", async () => {
    saved = { ...PRICING, perMonth: { ...PRICING.perMonth, 1: 200 } };
    expect(await render()).toContain('<span class="pr-num">$200</span>');
    unreadable = true;
    const h = await render();
    expect(h).toContain('<span class="pr-num">$150</span>');
    expect(h).toContain('<span class="pr-num">$125</span>');
    expect(h).toMatch(/>Choose 1 month</);
  });

  it("uses the built-in prices when there is no database at all", async () => {
    saved = { ...PRICING, perMonth: { ...PRICING.perMonth, 1: 200 } };
    noDb = true;
    expect(await render()).toContain('<span class="pr-num">$150</span>');
  });

  it("keeps a fallback for seconds, and the saved prices for the minutes profile", async () => {
    await render();
    expect(lives.at(-1)).toBe("minutes");
    unreadable = true;
    await render();
    expect(lives.at(-1)).toEqual({ stale: 300, revalidate: 5, expire: 300 });
  });
});
