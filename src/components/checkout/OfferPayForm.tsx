"use client";

import { startTransition, useActionState, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { unstable_rethrow } from "next/navigation";
import type { OfferPayState } from "@/app/checkout/offer/actions";
import AskLine from "@/components/site/AskLine";
import { OFFER_TEXT } from "@/lib/billing/offer-text";
import { RELOAD_MESSAGE } from "./CheckoutForm";

const noSubscribe = () => () => {};

type Action = (prev: OfferPayState, formData: FormData) => Promise<OfferPayState>;

/**
 * The action, with a call that fails in the browser turned into a message to reload, and the next press reloading the
 * page, as CheckoutForm's failSoft does (BotID leaves a failed script in the page). Next's redirect to Stripe is passed on.
 */
function failSoft(action: Action): Action {
  let failed = false;
  return async (prev, formData) => {
    if (failed) {
      window.location.reload();
      return prev;
    }
    try {
      return await action(prev, formData);
    } catch (err) {
      unstable_rethrow(err);
      failed = true;
      return { status: "error", message: RELOAD_MESSAGE };
    }
  };
}

/**
 * The Pay button on a waitlist entry's pay link. It sends the link's token (`token`, from the page's own URL) and
 * nothing else; the action works out the price again. When the action finds the link closed, paid or the plan no
 * longer sold, that text replaces the button.
 */
export default function OfferPayForm({ action, token, demo }: { action: Action; token: string; demo: boolean }) {
  const [safeAction] = useState(() => failSoft(action));
  const [state, formAction, pending] = useActionState(safeAction, { status: "idle" } as OfferPayState);
  const closed = useRef<HTMLHeadingElement>(null);
  const summary = useRef<HTMLSpanElement>(null);
  const done = useRef<HTMLParagraphElement>(null);
  const handled = useRef<OfferPayState | null>(null);
  // As CheckoutForm: the button waits for hydration, so a press always goes through the action with BotID's headers.
  const hydrated = useSyncExternalStore(noSubscribe, () => true, () => false);

  useEffect(() => {
    if (handled.current === state) return;
    handled.current = state;
    if (state.status === "error") summary.current?.focus();
    else if (state.status === "demo") done.current?.focus();
    else if (state.status !== "idle") closed.current?.focus();
  }, [state]);

  if (state.status === "gone" || state.status === "paid" || state.status === "not_sold") {
    const t = OFFER_TEXT[state.status];
    return (
      <div className="flex flex-col gap-2">
        <h2 ref={closed} tabIndex={-1} aria-describedby="offer-closed-text" className="display display-sm m-0">
          {t.heading}
        </h2>
        <p id="offer-closed-text" className="m-0 text-[length:var(--text-body)] text-[var(--color-text-muted)]">
          {t.text}
        </p>
        {t.ask ? <AskLine /> : null}
      </div>
    );
  }

  const onSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (pending) return;
    const data = new FormData();
    data.set("t", token);
    // The honeypot is the one field read from the page: people never see it, and bots fill it there.
    data.set("company_url_2", String(new FormData(e.currentTarget).get("company_url_2") ?? ""));
    startTransition(() => formAction(data));
  };

  return (
    <form method="post" onSubmit={onSubmit} className="flex flex-col gap-6" noValidate>
      {/* Honeypot: hidden from people and assistive tech; bots fill it. */}
      <div aria-hidden="true" style={{ position: "absolute", left: "-9999px" }}>
        <label>
          Leave this empty
          <input name="company_url_2" tabIndex={-1} autoComplete="off" />
        </label>
      </div>
      {demo ? (
        <p className="m-0 text-[length:var(--text-body-sm)] text-[var(--color-text-muted)]">This is a demo: nothing is charged and Stripe is never opened.</p>
      ) : null}
      <div className="flex flex-wrap items-center gap-5">
        <button type="submit" className="pill pill-primary" disabled={pending || !hydrated}>
          {pending ? "Opening Stripe" : "Continue to payment"}
        </button>
        {state.status === "error" ? (
          <span ref={summary} tabIndex={-1} className="apply-err" role="alert">
            {state.message}
          </span>
        ) : null}
      </div>
      {state.status === "demo" ? (
        <p ref={done} tabIndex={-1} role="status" className="m-0 text-[length:var(--text-body)] text-[var(--color-text-muted)]">
          Demo only: nothing was charged. In the real app this button opens Stripe&apos;s secure payment page.
        </p>
      ) : null}
    </form>
  );
}
