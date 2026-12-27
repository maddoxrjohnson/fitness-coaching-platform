import { prerender } from "react-dom/static";
import { expect, it, vi } from "vitest";
import { PRICING } from "@/lib/site/pricing";

// The spots are full here; the check is the action's, not the page's.
const readSiteFull = vi.fn(async () => true);
vi.mock("@/lib/site/capacity-store", () => ({ readSiteFull }));
vi.mock("@/lib/site/pricing-store", () => ({ getPricing: async () => PRICING }));
vi.mock("@/db/client", () => ({ getDb: async () => ({}) }));
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("./actions", () => ({ startCheckoutAction: async () => ({ status: "idle" }) }));
vi.mock("@/components/site/PanelPage", () => ({ default: ({ children }: { children: React.ReactNode }) => children }));

const { default: Page } = await import("./page");

it("shows the same payment form while the spots are full", async () => {
  const { prelude } = await prerender(<Page params={Promise.resolve({})} searchParams={Promise.resolve({ months: "3" })} />);
  const h = await new Response(prelude).text();
  expect(h).toMatch(/<h1[^>]*>Checkout<\/h1>/);
  expect(h).toContain("$420");
  expect(h).toContain("Continue to payment");
  expect(h).not.toMatch(/waitlist|spots|queue/i);
  expect(readSiteFull).not.toHaveBeenCalled();
});
