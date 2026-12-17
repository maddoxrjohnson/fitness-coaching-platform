"use client";

import { startTransition, useActionState, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { unstable_rethrow } from "next/navigation";
import type { CheckoutState } from "@/app/checkout/actions";
import { INTAKE_DONE } from "@/lib/intake/done-text";

type Field = { name: "name" | "email" | "phone" | "timezone"; label: string; hint?: string };

const FIELDS: Record<Field["name"], Field> = {
  name: { name: "name", label: "Name" },
  email: { name: "email", label: "Email", hint: "Stripe sends your receipt here." },
  phone: { name: "phone", label: "Phone", hint: "WhatsApp is how coaching runs, so use the number you have WhatsApp on." },
  timezone: { name: "timezone", label: "Time zone", hint: "Check-ins are due before noon in your time zone." },
};

const noSubscribe = () => () => {};

type Action = (prev: CheckoutState, formData: FormData) => Promise<CheckoutState>;

/** Shown when the call fails in the browser; differs from the server's unavailable message on purpose. */
export const RELOAD_MESSAGE = "Payment could not start. Reload the page and try again.";

/**
 * The action, with a call that fails in the browser (BotID's script blocked or missing, the network down) turned into
 * a message to reload, so the page keeps what was typed instead of showing an error page. Next's redirect to Stripe
 * arrives as a rejection too, and is passed on. After such a failure the next press reloads the page instead of
 * calling again: BotID leaves its failed script in the page and a second call would wait on it for ever.
 */
export function failSoft(action: Action, reload: () => void = () => window.location.reload()): Action {
  let failed = false;
  return async (prev, formData) => {
    if (failed) {
      reload();
      return prev;
    }
    try {
      return await action(prev, formData);
    } catch (err) {
      unstable_rethrow(err);
      failed = true;
      return { status: "error", message: RELOAD_MESSAGE, errors: {} };
    }
  };
}

const legalLink = "underline underline-offset-4 text-[var(--color-link)]";

type Values = Record<Field["name"], string>;

export default function CheckoutForm({
  action,
  plan,
  months,
  demo,
  waitlist = false,
}: {
  action: Action;
  plan: "monthly" | "upfront";
  months: number;
  demo: boolean;
  /** The spots are full: the form joins the waitlist, and says so to the action. */
  waitlist?: boolean;
}) {
  const [safeAction] = useState(() => failSoft(action));
  const [state, formAction, pending] = useActionState(safeAction, { status: "idle" } as CheckoutState);
  // Every field lives in state and the form is sent from it: React resets form fields after a form action, and
  // what was typed must survive a failed attempt.
  const [values, setValues] = useState<Values>({ name: "", email: "", phone: "", timezone: "" });
  const [agree, setAgree] = useState(false);
  const summary = useRef<HTMLSpanElement>(null);
  const done = useRef<HTMLParagraphElement>(null);
  const already = useRef<HTMLHeadingElement>(null);
  const handled = useRef<CheckoutState | null>(null);
  const errors = state.status === "error" ? state.errors : {};
  // False in the server render and until hydration. The button waits for it: before then onSubmit is not attached, so a
  // submit would be the browser's own (a GET of this page with the typed details in its URL), never the action with
  // the BotID headers it checks. A disabled default button also stops Enter from submitting.
  const hydrated = useSyncExternalStore(noSubscribe, () => true, () => false);

  // The browser knows the visitor's zone; they can still change it. Only fill it while it is empty.
  useEffect(() => {
    try {
      const detected = Intl.DateTimeFormat().resolvedOptions().timeZone;
      setValues((v) => (v.timezone ? v : { ...v, timezone: detected }));
    } catch {}
  }, []);

  // Move focus once per result: to the error summary after a failed attempt, to the note after a demo one.
  useEffect(() => {
    if (handled.current === state) return;
    handled.current = state;
    if (state.status === "error") summary.current?.focus();
    if (state.status === "demo") done.current?.focus();
    if (state.status === "waitlisted") already.current?.focus();
  }, [state]);

  const onSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (pending) return;
    const data = new FormData();
    for (const [k, v] of Object.entries(values)) data.set(k, v);
    if (agree) data.set("agree", "on");
    data.set("plan", plan);
    data.set("months", String(months));
    if (waitlist) data.set("waitlist", "1");
    // The honeypot is the one field read from the page: people never see it, and bots fill it there.
    data.set("company_url_2", String(new FormData(e.currentTarget).get("company_url_2") ?? ""));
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

  const set = (n: Field["name"]) => (e: React.ChangeEvent<HTMLInputElement>) => setValues((v) => ({ ...v, [n]: e.target.value }));

  const label = (f: Field, control: (p: { id: string; describedBy?: string }) => React.ReactNode) => {
    const err = errors[f.name];
    const ids = [f.hint ? `${f.name}-hint` : null, err ? `${f.name}-err` : null].filter(Boolean).join(" ");
    return (
      <div className="flex flex-col gap-1.5">
        <label htmlFor={f.name} className="text-[length:var(--text-body-sm)] font-medium">
          {f.label}
        </label>
        {f.hint ? (
          <span id={`${f.name}-hint`} className="text-[length:var(--text-caption)] font-medium text-[var(--color-text-muted)]">
            {f.hint}
          </span>
        ) : null}
        {control({ id: f.name, describedBy: ids || undefined })}
        {err ? (
          <span id={`${f.name}-err`} className="apply-err">
            {err}
          </span>
        ) : null}
      </div>
    );
  };
  const bad = (n: keyof typeof errors) => (errors[n] ? true : undefined);

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-6" noValidate>
      {label(FIELDS.name, (a) => (
        <input id={a.id} aria-describedby={a.describedBy} className="apply-input" name="name" value={values.name} onChange={set("name")} autoComplete="name" maxLength={80} required aria-invalid={bad("name")} />
      ))}
      {label(waitlist ? { ...FIELDS.email, hint: "So I can reach you when a spot opens." } : FIELDS.email, (a) => (
        <input id={a.id} aria-describedby={a.describedBy} className="apply-input" name="email" type="email" value={values.email} onChange={set("email")} autoComplete="email" maxLength={254} required aria-invalid={bad("email")} />
      ))}
      {label(FIELDS.phone, (a) => (
        <input id={a.id} aria-describedby={a.describedBy} className="apply-input" name="phone" type="tel" value={values.phone} onChange={set("phone")} autoComplete="tel" maxLength={30} required aria-invalid={bad("phone")} />
      ))}
      {label(FIELDS.timezone, (a) => (
        <input id={a.id} aria-describedby={a.describedBy} className="apply-input" name="timezone" value={values.timezone} onChange={set("timezone")} placeholder="America/New_York" maxLength={64} required aria-invalid={bad("timezone")} />
      ))}

      {/* Honeypot: hidden from people and assistive tech; bots fill it. */}
      <div aria-hidden="true" style={{ position: "absolute", left: "-9999px" }}>
        <label>
          Leave this empty
          <input name="company_url_2" tabIndex={-1} autoComplete="off" />
        </label>
      </div>

      <div className="flex flex-col gap-1.5">
        <div className="flex items-start gap-3">
          <input
            id="agree"
            type="checkbox"
            className="mt-1 h-5 w-5 flex-none [accent-color:var(--color-primary)]"
            checked={agree}
            onChange={(e) => setAgree(e.target.checked)}
            required
            aria-invalid={bad("agree")}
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
              Privacy policy<span className="sr-only"> (opens in a new tab)</span>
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
          {pending ? (demo || waitlist ? "Sending" : "Opening Stripe") : waitlist ? "Continue to the intake form" : "Continue to payment"}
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
