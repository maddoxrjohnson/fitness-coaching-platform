import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { OFFER_TEXT } from "@/lib/billing/offer-text";

// Only the state the form would be in after its action matters here.
let state: { status: string; message?: string; billing?: string } = { status: "idle" };
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return { ...react, useActionState: () => [state, () => {}, false] };
});

const { default: OfferPayForm } = await import("./OfferPayForm");

describe("OfferPayForm once its link is closed", () => {
  it("shows the closed text, with the question form's link only where it says to write to him", () => {
    for (const status of ["gone", "paid", "not_sold"] as const) {
      state = { status };
      const html = renderToStaticMarkup(<OfferPayForm action={async () => ({ status: "idle" })} token="tok" months={1} total="$150" demo={false} />);
      expect(html, status).toContain(OFFER_TEXT[status].heading);
      expect(html, status).not.toContain("<form");
      expect(html.includes('href="/ask"'), status).toBe(status !== "paid");
    }
  });
});

describe("OfferPayForm while open", () => {
  it("posts, so a native submit never puts anything in the URL", () => {
    state = { status: "idle" };
    const html = renderToStaticMarkup(<OfferPayForm action={async () => ({ status: "idle" })} token="tok" months={1} total="$150" demo={false} />);
    expect(html).toMatch(/<form[^>]*method="post"/);
  });

  it("asks for Renew or Pay once with nothing ticked, and shows its error", () => {
    state = { status: "error", message: "Fix the highlighted field.", billing: "Choose Renew automatically or Pay once." };
    const html = renderToStaticMarkup(<OfferPayForm action={async () => ({ status: "idle" })} token="tok" months={1} total="$150" demo={false} />);
    expect(html).toContain("Renews every month at $150 until you cancel.");
    expect(html).toContain("One payment of $150 for 1 month. It does not renew.");
    expect(html).not.toContain("checked");
    expect(html).toContain('id="billing-err"');
    expect(html.match(/aria-invalid="true"/g)).toHaveLength(1);
  });
});
