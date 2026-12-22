"use client";

import { startTransition, useActionState, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { OfferPayState } from "@/app/checkout/offer/actions";
import { failSoft } from "@/components/form/fail-soft";
import Honeypot from "@/components/form/Honeypot";
import { focusFirstError, openedAfresh, typedSoFar } from "@/components/form/keep-typed";
import { useHydrated } from "@/components/form/use-hydrated";
import AskLine from "@/components/site/AskLine";
import { type Billing, RELOAD_MESSAGE, isBilling } from "@/lib/billing/checkout-text";
import { OFFER_TEXT } from "@/lib/billing/offer-text";
import { HONEYPOT, honeypotOf } from "@/lib/site/honeypot";
import BillingChoice from "./BillingChoice";

type Action = (prev: OfferPayState, formData: FormData) => Promise<OfferPayState>;

/** What a call that fails in the browser shows; the next press then reloads the page (failSoft). */
const NOT_SENT: OfferPayState = { status: "error", message: RELOAD_MESSAGE };

/**
 * The Pay button on a waitlist entry's pay link. It sends the link's token (`token`, from the page's own URL) and how
 * they want to pay, nothing else; the action works out the price again. When the action finds the link closed, paid or the plan no
 * longer sold, that text replaces the button.
 */
export default function OfferPayForm({ action, token, months, total, demo }: { action: Action; token: string; months: number; total: string; demo: boolean }) {
  const [safeAction] = useState(() => failSoft(action, NOT_SENT));
  const [state, formAction, pending] = useActionState(safeAction, { status: "idle" } as OfferPayState);
  const [billing, setBilling] = useState<Billing | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const closed = useRef<HTMLHeadingElement>(null);
  const summary = useRef<HTMLSpanElement>(null);
  const done = useRef<HTMLParagraphElement>(null);
  const handled = useRef<OfferPayState | null>(null);
  // As CheckoutForm: the button waits for hydration, so a press always goes through the action with BotID's headers.
  const hydrated = useHydrated();

  // A pick made before the page was ready, as CheckoutForm keeps it; never one from an earlier load.
  useLayoutEffect(() => {
    const [picked] = typedSoFar(form.current?.elements ?? []).ticked.billing ?? [];
    if (isBilling(picked) && openedAfresh()) setBilling(picked);
  }, []);

  useEffect(() => {
    if (handled.current === state) return;
    handled.current = state;
    if (state.status === "error") focusFirstError(form.current, summary.current);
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
    data.set("billing", billing ?? "");
    // The honeypot is the one field read from the page: people never see it, and bots fill it there.
    data.set(HONEYPOT, honeypotOf(new FormData(e.currentTarget)));
    startTransition(() => formAction(data));
  };

  return (
    <form ref={form} method="post" onSubmit={onSubmit} className="flex flex-col gap-6" noValidate>
      <Honeypot />
      <BillingChoice months={months} total={total} value={billing} onChange={setBilling} error={state.status === "error" ? state.billing : undefined} />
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
