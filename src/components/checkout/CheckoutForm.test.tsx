import { redirect } from "next/navigation";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { CheckoutState } from "@/app/checkout/actions";

// The form's state comes from useActionState, mocked to the idle form.
const current: CheckoutState = { status: "idle" };
vi.mock("react", async (original) => ({ ...(await original<typeof import("react")>()), useActionState: () => [current, () => {}, false] }));

const { default: CheckoutForm, failSoft, RELOAD_MESSAGE } = await import("./CheckoutForm");

const render = () => renderToStaticMarkup(<CheckoutForm action={async (s) => s} plan="upfront" months={3} demo={false} />);
const fd = () => new FormData();

describe("CheckoutForm", () => {
  it("renders the submit button disabled until hydration, so nothing is sent without the BotID headers", () => {
    const button = render().match(/<button[^>]*type="submit"[^>]*>[^<]*<\/button>/)?.[0];
    expect(button).toMatch(/\sdisabled=""/);
    expect(button).toContain("Continue to payment");
  });
});

describe("failSoft", () => {
  it("passes the action's result through", async () => {
    const result: CheckoutState = { status: "error", message: "Fix the highlighted fields.", errors: { email: "Enter an email." } };
    expect(await failSoft(async () => result)({ status: "idle" }, fd())).toBe(result);
  });

  it("turns a call that fails in the browser into a reload message, and the next press reloads instead of calling", async () => {
    const action = vi.fn(async (): Promise<CheckoutState> => {
      throw new TypeError("Failed to fetch");
    });
    const reload = vi.fn();
    const safe = failSoft(action, reload);
    const first = await safe({ status: "idle" }, fd());
    expect(first).toEqual({ status: "error", message: RELOAD_MESSAGE, errors: {} });
    expect(RELOAD_MESSAGE).not.toMatch(/^Payments are not available/);
    expect(reload).not.toHaveBeenCalled();
    expect(await safe(first, fd())).toBe(first);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(action).toHaveBeenCalledTimes(1);
  });

  it("passes Next's redirect to Stripe on", async () => {
    const redirecting = failSoft(async () => redirect("https://checkout.stripe.example/c/pay/cs_test_form"));
    await expect(redirecting({ status: "idle" }, fd())).rejects.toMatchObject({ digest: expect.stringMatching(/^NEXT_REDIRECT/) });
  });
});
