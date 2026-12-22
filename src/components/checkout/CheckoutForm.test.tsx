import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { CheckoutState } from "@/app/checkout/actions";
import { RELOAD_MESSAGE } from "@/lib/billing/checkout-text";
import { zoneGroups } from "@/lib/site/time-zones";

// The form's state comes from useActionState, mocked to what each test sets (idle at first).
let current: CheckoutState = { status: "idle" };
vi.mock("react", async (original) => ({ ...(await original<typeof import("react")>()), useActionState: () => [current, () => {}, false] }));

const { default: CheckoutForm, NOT_SENT } = await import("./CheckoutForm");

const render = (waitlist = false) => renderToStaticMarkup(<CheckoutForm action={async (s) => s} months={3} total="$420" demo={false} zones={zoneGroups()} waitlist={waitlist} />);

describe("CheckoutForm", () => {
  it("renders the submit button disabled until hydration, so nothing is sent without the BotID headers", () => {
    const button = render().match(/<button[^>]*type="submit"[^>]*>[^<]*<\/button>/)?.[0];
    expect(button).toMatch(/\sdisabled=""/);
    expect(button).toContain("Continue to payment");
    expect(render().match(/<form[^>]*>/)?.[0]).toContain('method="post"');
  });

  it("names every field and marks each one with an error, which early typing and the focus on the first error rely on", () => {
    current = { status: "error", message: "Fix the highlighted fields.", errors: { name: "e", email: "e", phone: "e", timezone: "e", agree: "e" } };
    const inputs = [...render().matchAll(/<(?:input|select)[^>]*>/g)].map((m) => m[0]);
    current = { status: "idle" };
    for (const n of ["name", "email", "phone", "timezone", "agree"]) {
      const input = inputs.find((i) => i.includes(` name="${n}"`));
      expect(input, n).toContain('aria-invalid="true"');
    }
  });
});

describe("Renew automatically or Pay once", () => {
  const radios = (html: string) => [...html.matchAll(/<input[^>]*type="radio"[^>]*>/g)].map((m) => m[0]);

  it("is a required pick with nothing ticked, each option with its exact terms", () => {
    const html = render();
    expect(radios(html)).toHaveLength(2);
    for (const r of radios(html)) {
      expect(r).toContain('name="billing"');
      expect(r).toContain('required=""');
      expect(r).not.toContain("checked");
    }
    // In the option's own label, so a screen reader hears the terms with it.
    expect(html).toMatch(/<label[^>]*><input[^>]*value="renew"[^>]*\/?>(<span[^>]*>)+Renew automatically<\/span><span>Renews every 3 months at \$420 until you cancel\. The first term starts the day you pay\. You can cancel online any time\.<\/span>/);
    expect(html).toMatch(/<label[^>]*><input[^>]*value="once"[^>]*\/?>(<span[^>]*>)+Pay once<\/span><span>One payment of \$420 for 3 months\. It does not renew\.<\/span>/);
  });

  it("shows its own error, tied to the group", () => {
    current = { status: "error", message: "Fix the highlighted fields.", errors: { billing: "Choose Renew automatically or Pay once." } };
    const html = render();
    current = { status: "idle" };
    expect(html).toMatch(/<fieldset role="radiogroup"[^>]*aria-invalid="true"[^>]*aria-describedby="billing-err"[^>]*tabindex="-1"/i);
    expect(html).toContain('<span id="billing-err" class="apply-err">Choose Renew automatically or Pay once.</span>');
  });

  it("is not asked to join the waitlist, until the action says this client can pay now", () => {
    expect(radios(render(true))).toHaveLength(0);
    expect(render(true)).toContain("Continue to the intake form");
    current = { status: "error", message: "Fix the highlighted fields.", errors: { billing: "Choose Renew automatically or Pay once." } };
    const html = render(true);
    current = { status: "idle" };
    expect(radios(html)).toHaveLength(2);
    expect(html).toContain("Continue to payment");
  });
});

describe("the time zone menu", () => {
  it("starts on no zone, never a wrong one, until the browser's own is read", () => {
    const menu = render().match(/<select.*<\/select>/)?.[0] ?? "";
    expect(menu).toContain('<option value="" selected="">Choose your time zone</option>');
    expect(menu.match(/ selected=""/g)).toHaveLength(1);
    expect(menu).toContain('<option value="America/New_York">Eastern time (New York)</option>');
  });
});

describe("a call that fails in the browser", () => {
  it("asks for a reload in words the server's own unavailable message never uses", () => {
    expect(NOT_SENT).toEqual({ status: "error", message: RELOAD_MESSAGE, errors: {} });
    expect(RELOAD_MESSAGE).not.toMatch(/^Payments are not available/);
  });
});
