import { redirect } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";

type State = { status: "idle" } | { status: "error"; message: string };

const FAILED: State = { status: "error", message: "Reload the page and try again." };
const fd = () => new FormData();

// It remembers a failure for as long as the page is loaded, so each test loads its own.
let failSoft: typeof import("./fail-soft").failSoft;
beforeEach(async () => {
  vi.resetModules();
  ({ failSoft } = await import("./fail-soft"));
});

describe("failSoft", () => {
  it("passes the action's result through", async () => {
    const result: State = { status: "error", message: "Fix the highlighted fields." };
    expect(await failSoft<State>(async () => result, FAILED)({ status: "idle" }, fd())).toBe(result);
  });

  it("turns a call that fails in the browser into the failed state, and the next press reloads instead of calling", async () => {
    const action = vi.fn(async (): Promise<State> => {
      throw new TypeError("Failed to fetch");
    });
    const reload = vi.fn();
    const safe = failSoft(action, FAILED, reload);
    const first = await safe({ status: "idle" }, fd());
    expect(first).toEqual(FAILED);
    expect(reload).not.toHaveBeenCalled();
    expect(await safe(first, fd())).toBe(first);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(action).toHaveBeenCalledTimes(1);
  });

  it("never calls again from a form opened since on the same page load: that one says so first, then reloads", async () => {
    await failSoft<State>(async () => Promise.reject(new TypeError("Failed to fetch")), FAILED)({ status: "idle" }, fd());
    const action = vi.fn(async (): Promise<State> => ({ status: "idle" }));
    const reload = vi.fn();
    const other = failSoft(action, FAILED, reload);
    // Shown before the reload, as the form keeps what was typed once it shows this.
    const first = await other({ status: "idle" }, fd());
    expect(first).toBe(FAILED);
    expect(reload).not.toHaveBeenCalled();
    await other(first, fd());
    expect(reload).toHaveBeenCalledTimes(1);
    expect(action).not.toHaveBeenCalled();
  });

  it("passes Next's redirect to Stripe on", async () => {
    const redirecting = failSoft<State>(async () => redirect("https://checkout.stripe.example/c/pay/cs_test_form"), FAILED);
    await expect(redirecting({ status: "idle" }, fd())).rejects.toMatchObject({ digest: expect.stringMatching(/^NEXT_REDIRECT/) });
  });
});
