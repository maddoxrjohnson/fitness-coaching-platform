"use client";

import { startTransition, useActionState, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CheckoutState } from "@/app/checkout/actions";
import { failSoft } from "@/components/form/fail-soft";
import Field from "@/components/form/Field";
import Honeypot from "@/components/form/Honeypot";
import { focusFirstError, keepInTab, openedAfresh, pick, takeKept, typedSoFar } from "@/components/form/keep-typed";
import { useHydrated } from "@/components/form/use-hydrated";
import { canonicalZone } from "@/lib/applications/validate";
import { type Billing, RELOAD_MESSAGE, SPOT_OPENED, isBilling } from "@/lib/billing/checkout-text";
import { INTAKE_DONE } from "@/lib/intake/done-text";
import { HONEYPOT, honeypotOf } from "@/lib/site/honeypot";
import { type ZoneGroup, unlistedZone } from "@/lib/site/time-zones";
import BillingChoice from "./BillingChoice";

type Name = "name" | "email" | "phone" | "timezone";

const FIELDS: Record<Name, { label: string; hint?: string }> = {
  name: { label: "Name" },
  email: { label: "Email", hint: "Stripe sends your receipt here." },
  phone: { label: "Phone", hint: "WhatsApp is how coaching runs, so use the number you have WhatsApp on." },
  timezone: { label: "Time zone", hint: "Check-ins are due before noon in your time zone." },
};

const NAMES = ["name", "email", "phone", "timezone"] as const;
const KEPT = "checkout-form";

type Action = (prev: CheckoutState, formData: FormData) => Promise<CheckoutState>;

/** What a call that fails in the browser shows; the next press then reloads the page (failSoft). */
export const NOT_SENT: CheckoutState = { status: "error", message: RELOAD_MESSAGE, errors: {} };

const legalLink = "underline underline-offset-4 text-[var(--color-link)]";

type Values = Record<Name, string>;

export default function CheckoutForm({
  action,
  months,
  total,
  demo,
  zones,
  waitlist = false,
}: {
  action: Action;
  months: number;
  /** The whole term's price as shown ("$420"). */
  total: string;
  demo: boolean;
  /** The time zone menu, built on the server (zoneGroups). */
  zones: ZoneGroup[];
  /** The spots are full: the form joins the waitlist, and says so to the action. */
  waitlist?: boolean;
}) {
  const [safeAction] = useState(() => failSoft(action, NOT_SENT));
  const [state, formAction, pending] = useActionState(safeAction, { status: "idle" } as CheckoutState);
  // Every field lives in state and the form is sent from it: React resets form fields after a form action, and
  // what was typed must survive a failed attempt.
  const [values, setValues] = useState<Values>({ name: "", email: "", phone: "", timezone: "" });
  const [agree, setAgree] = useState(false);
  const [billing, setBilling] = useState<Billing | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const summary = useRef<HTMLSpanElement>(null);
  const done = useRef<HTMLParagraphElement>(null);
  const already = useRef<HTMLHeadingElement>(null);
  const handled = useRef<CheckoutState | null>(null);
  const errors = state.status === "error" ? state.errors : {};
  // False in the server render and until hydration. The button waits for it: before then onSubmit is not attached, so a
  // submit would be the browser's own, never the action with the BotID headers it checks. A disabled default button also
  // stops Enter from submitting. method="post" below keeps the typed details out of the URL should a native submit still
  // happen (an extension calling form.submit(), say); Next just renders the page again for it.
  const hydrated = useHydrated();

  // Start from what was typed before the page was ready, or before the reload a failed send asked for. The agreement and
  // the way to pay are never carried over from an earlier load: they are picked on the page that is sent.
  useLayoutEffect(() => {
    const typed = typedSoFar(form.current?.elements ?? []);
    const before = { ...pick(NAMES, takeKept(KEPT)), ...pick(NAMES, typed.text) };
    if (Object.keys(before).length) setValues((v) => ({ ...v, ...before }));
    if (!openedAfresh()) return;
    if (typed.ticked.agree) setAgree(true);
    const [picked] = typed.ticked.billing ?? [];
    if (isBilling(picked)) setBilling(picked);
  }, []);

  const mustReload = state.status === "error" && (state.message === RELOAD_MESSAGE || state.message === SPOT_OPENED);
  useEffect(() => {
    if (mustReload) keepInTab(KEPT, values);
  }, [mustReload, values]);

  // The browser knows the visitor's zone; they can still change it. Only fill it while it is empty, and only with a zone
  // the server takes: a browser that cannot tell may say "Etc/Unknown", and then the visitor chooses.
  useEffect(() => {
    try {
      const detected = canonicalZone(Intl.DateTimeFormat().resolvedOptions().timeZone) ?? "";
      // Known only in the browser, so it is set once the page is there; a first render with it would not match the server's.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setValues((v) => (v.timezone ? v : { ...v, timezone: detected }));
    } catch {}
  }, []);

  // Move focus once per result: to the first field to fix after a failed attempt, to the note after a demo one.
  useEffect(() => {
    if (handled.current === state) return;
    handled.current = state;
    if (state.status === "error") focusFirstError(form.current, summary.current);
    if (state.status === "demo") done.current?.focus();
    if (state.status === "waitlisted") already.current?.focus();
  }, [state]);

  const onSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (pending) return;
    const data = new FormData();
    for (const [k, v] of Object.entries(values)) data.set(k, v);
    if (agree) data.set("agree", "on");
    data.set("months", String(months));
    // Sent even while empty: the action takes a form without the field for a page from before the choice.
    data.set("billing", billing ?? "");
    if (waitlist) data.set("waitlist", "1");
    // The honeypot is the one field read from the page: people never see it, and bots fill it there.
    data.set(HONEYPOT, honeypotOf(new FormData(e.currentTarget)));
    startTransition(() => formAction(data));
  };

  // Already on the waitlist with an intake in: the waitlisted text in place of the form, as the intake page shows it.
  if (state.status === "waitlisted") {
    return (
      <div className="flex flex-col gap-2">
        <h2 ref={already} tabIndex={-1} aria-describedby="checkout-waitlisted-text" className="display display-sm m-0">
          {INTAKE_DONE.waitlisted.heading}
        </h2>
        <p id="checkout-waitlisted-text" className="m-0 text-[length:var(--text-body)] text-[var(--color-text-muted)]">
          {INTAKE_DONE.waitlisted.text}
        </p>
      </div>
    );
  }

  const set = (n: Name) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setValues((v) => ({ ...v, [n]: e.target.value }));

  // Joining the waitlist charges nothing, so it does not ask how to pay until the action finds a client who can pay now.
  const askBilling = !waitlist || Boolean(errors.billing) || billing !== null;
  const unlisted = unlistedZone(zones, values.timezone);

  return (
    <form ref={form} method="post" onSubmit={onSubmit} className="flex flex-col gap-6" noValidate>
      <Field name="name" {...FIELDS.name} error={errors.name}>
        {(a) => (
          <input id={a.id} aria-describedby={a.describedBy} className="apply-input" name="name" value={values.name} onChange={set("name")} autoComplete="name" maxLength={80} required aria-invalid={a.invalid} />
        )}
      </Field>
      <Field name="email" {...FIELDS.email} hint={waitlist ? "So I can reach you when a spot opens." : FIELDS.email.hint} error={errors.email}>
        {(a) => (
          <input id={a.id} aria-describedby={a.describedBy} className="apply-input" name="email" type="email" value={values.email} onChange={set("email")} autoComplete="email" maxLength={254} required aria-invalid={a.invalid} />
        )}
      </Field>
      <Field name="phone" {...FIELDS.phone} error={errors.phone}>
        {(a) => (
          <input id={a.id} aria-describedby={a.describedBy} className="apply-input" name="phone" type="tel" value={values.phone} onChange={set("phone")} autoComplete="tel" maxLength={30} required aria-invalid={a.invalid} />
        )}
      </Field>
      <Field name="timezone" {...FIELDS.timezone} error={errors.timezone}>
        {(a) => (
          <select id={a.id} aria-describedby={a.describedBy} className="apply-input" name="timezone" value={values.timezone} onChange={set("timezone")} required aria-invalid={a.invalid}>
            <option value="">Choose your time zone</option>
            {unlisted ? <option value={unlisted.value}>{unlisted.label}</option> : null}
            {zones.map((g) => (
              <optgroup key={g.label} label={g.label}>
                {g.zones.map((z) => (
                  <option key={z.value} value={z.value}>
                    {z.label}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        )}
      </Field>

      <Honeypot />

      {askBilling ? <BillingChoice months={months} total={total} value={billing} onChange={setBilling} error={errors.billing} /> : null}

      <div className="flex flex-col gap-1.5">
        <div className="flex items-start gap-3">
          <input
            id="agree"
            name="agree"
            type="checkbox"
            className="mt-1 h-5 w-5 flex-none [accent-color:var(--color-primary)]"
            checked={agree}
            onChange={(e) => setAgree(e.target.checked)}
            required
            aria-invalid={errors.agree ? true : undefined}
            aria-describedby={errors.agree ? "agree-err" : undefined}
          />
          {/* New tab, so following a link never leaves a half-filled form behind. */}
          <label htmlFor="agree" className="text-[length:var(--text-body-sm)]">
            I am 18 or over and agree to the{" "}
            <a className={legalLink} href="/terms" target="_blank" rel="noopener">
              Terms<span className="sr-only"> (opens in a new tab)</span>
            </a>{" "}
            and{" "}
            <a className={legalLink} href="/privacy" target="_blank" rel="noopener">
              Privacy Policy<span className="sr-only"> (opens in a new tab)</span>
            </a>
          </label>
        </div>
        {errors.agree ? (
          <span id="agree-err" className="apply-err">
            {errors.agree}
          </span>
        ) : null}
      </div>

      {demo ? (
        <p className="m-0 text-[length:var(--text-body-sm)] text-[var(--color-text-muted)]">This is a demo: nothing is charged and Stripe is never opened.</p>
      ) : null}

      <div className="flex flex-wrap items-center gap-5">
        <button type="submit" className="pill pill-primary" disabled={pending || !hydrated}>
          {pending ? (demo || !askBilling ? "Sending" : "Opening Stripe") : askBilling ? "Continue to payment" : "Continue to the intake form"}
        </button>
        {state.status === "error" ? (
          <span ref={summary} tabIndex={-1} className="apply-err" role="alert">
            {state.errors.plan ?? state.message}
          </span>
        ) : null}
      </div>
      {state.status === "demo" ? (
        <p ref={done} tabIndex={-1} role="status" className="m-0 text-[length:var(--text-body)] text-[var(--color-text-muted)]">
          Demo only: your details were not kept and nothing was charged. In the real app this button opens Stripe&apos;s secure payment page.
        </p>
      ) : null}
    </form>
  );
}
