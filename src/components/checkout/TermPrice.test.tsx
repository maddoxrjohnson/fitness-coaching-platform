import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { TermChoice } from "@/lib/billing/checkout";
import TermPrice from "./TermPrice";

const choice = (over: Partial<TermChoice> = {}): TermChoice => ({ months: 3, amountCents: 42000, perMonthCents: 14000, currency: "USD", ...over }) as TermChoice;

describe("TermPrice", () => {
  it("says what the term saves and links back to the plans on the checkout", () => {
    const h = renderToStaticMarkup(<TermPrice choice={choice()} saving={30} change />);
    expect(h).toContain("3 months of coaching</h2>");
    expect(h).toContain("$140 a month. You save $30.</p>");
    expect(h).toMatch(/<a [^>]*href="\/#pricing">Change plan<\/a>/);
  });

  it("claims no saving where there is none, and a single month shows only its price", () => {
    expect(renderToStaticMarkup(<TermPrice choice={choice()} saving={0} change />)).not.toContain("You save");
    expect(renderToStaticMarkup(<TermPrice choice={choice({ months: 1, amountCents: 15000, perMonthCents: 15000 })} change />)).not.toContain("a month.");
  });

  it("shows an offer's term and price alone: it cannot be changed there", () => {
    const h = renderToStaticMarkup(<TermPrice choice={choice()} />);
    expect(h).toContain("$420");
    expect(h).not.toMatch(/Change plan|You save/);
  });
});
