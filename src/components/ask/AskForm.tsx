"use client";

import { startTransition, useActionState, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { unstable_rethrow } from "next/navigation";
import type { AskState } from "@/app/ask/actions";
import { focusFirstError, keepInTab, pick, takeKept, typedSoFar } from "@/components/form/keep-typed";
import { QUESTION_MAX } from "@/lib/questions/limits";

type Name = "name" | "email" | "body";

const FIELDS: Record<Name, { label: string; hint?: string }> = {
  name: { label: "Name" },
  email: { label: "Email" },
  body: { label: "Your question", hint: `Up to ${QUESTION_MAX} characters.` },
};

const NAMES = ["name", "email", "body"] as const;
const KEPT = "ask-form";

const noSubscribe = () => () => {};

type Action = (prev: AskState, formData: FormData) => Promise<AskState>;

/** Shown when the call fails in the browser; differs from the server's unavailable message on purpose. */
export const RELOAD_MESSAGE = "Your question could not be sent. Reload the page and try again.";

/**
 * The action, with a call that fails in the browser (BotID's script blocked or missing, the network down) turned into
 * a message to reload, so the page keeps what was typed. After such a failure the next press reloads the page instead
 * of calling again, as on the checkout form (CheckoutForm's failSoft): a second call would wait on BotID's failed script.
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

export default function AskForm({ action, demo }: { action: Action; demo: boolean }) {
  const [safeAction] = useState(() => failSoft(action));
  const [state, formAction, pending] = useActionState(safeAction, { status: "idle" } as AskState);
  // Every field lives in state and the form is sent from it: React resets form fields after a form action, and what
  // was typed must survive a failed attempt.
  const [values, setValues] = useState<Record<Name, string>>({ name: "", email: "", body: "" });
  const form = useRef<HTMLFormElement>(null);
  const summary = useRef<HTMLSpanElement>(null);
  const done = useRef<HTMLParagraphElement>(null);
  const handled = useRef<AskState | null>(null);
  const errors = state.status === "error" ? state.errors : {};
  // The button waits for hydration, as on the checkout form: before then a submit would be the browser's own, never the
  // action with BotID's headers; method="post" keeps the typed details out of the URL should one still happen.
  const hydrated = useSyncExternalStore(noSubscribe, () => true, () => false);

  // Start from what was typed before the page was ready, or before the reload a failed send asked for.
  useLayoutEffect(() => {
    const before = { ...pick(NAMES, takeKept(KEPT)), ...pick(NAMES, typedSoFar(form.current?.elements ?? []).text) };
    if (Object.keys(before).length) setValues((v) => ({ ...v, ...before }));
  }, []);

  const mustReload = state.status === "error" && state.message === RELOAD_MESSAGE;
  useEffect(() => {
    if (mustReload) keepInTab(KEPT, values);
  }, [mustReload, values]);

  // Move focus once per result: to the first field to fix after a failed attempt, to the note after a sent one.
  useEffect(() => {
    if (handled.current === state) return;
    handled.current = state;
    if (state.status === "error") focusFirstError(form.current, summary.current);
    if (state.status === "sent" || state.status === "demo") done.current?.focus();
  }, [state]);

  if (state.status === "sent" || state.status === "demo") {
    return (
      <p ref={done} tabIndex={-1} role="status" className="m-0 text-[length:var(--text-body-lg)]">
        {state.status === "sent" ? "Thanks. I'll reply to your email myself." : "Demo only: your question was not kept or sent."}
      </p>
    );
  }

  const onSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (pending) return;
    const data = new FormData();
    for (const [k, v] of Object.entries(values)) data.set(k, v);
    // The honeypot is the one field read from the page: people never see it, and bots fill it there.
    data.set("company_url_2", String(new FormData(e.currentTarget).get("company_url_2") ?? ""));
    startTransition(() => formAction(data));
  };

  const set = (n: Name) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setValues((v) => ({ ...v, [n]: e.target.value }));

  const field = (n: Name, control: (p: { id: string; describedBy?: string; invalid?: true }) => React.ReactNode) => {
    const f = FIELDS[n];
    const err = errors[n];
    const ids = [f.hint ? `${n}-hint` : null, err ? `${n}-err` : null].filter(Boolean).join(" ");
    return (
      <div className="flex flex-col gap-1.5">
        <label htmlFor={n} className="text-[length:var(--text-body-sm)] font-medium">
          {f.label}
        </label>
        {f.hint ? (
          <span id={`${n}-hint`} className="text-[length:var(--text-caption)] font-medium text-[var(--color-text-muted)]">
            {f.hint}
          </span>
        ) : null}
        {control({ id: n, describedBy: ids || undefined, invalid: err ? true : undefined })}
        {err ? (
          <span id={`${n}-err`} className="apply-err">
            {err}
          </span>
        ) : null}
      </div>
    );
  };

  return (
    <form ref={form} method="post" onSubmit={onSubmit} className="flex flex-col gap-6" noValidate>
      {field("name", (a) => (
        <input id={a.id} aria-describedby={a.describedBy} className="apply-input" name="name" value={values.name} onChange={set("name")} autoComplete="name" maxLength={80} required aria-invalid={a.invalid} />
      ))}
      {field("email", (a) => (
        <input id={a.id} aria-describedby={a.describedBy} className="apply-input" name="email" type="email" value={values.email} onChange={set("email")} autoComplete="email" maxLength={254} required aria-invalid={a.invalid} />
      ))}
      {field("body", (a) => (
        <textarea id={a.id} aria-describedby={a.describedBy} className="apply-input" name="body" rows={7} value={values.body} onChange={set("body")} maxLength={QUESTION_MAX} required aria-invalid={a.invalid} />
      ))}

      {/* Honeypot: hidden from people and assistive tech; bots fill it. */}
      <div aria-hidden="true" style={{ position: "absolute", left: "-9999px" }}>
        <label>
          Leave this empty
          <input name="company_url_2" tabIndex={-1} autoComplete="off" />
        </label>
      </div>

      {demo ? <p className="m-0 text-[length:var(--text-body-sm)] text-[var(--color-text-muted)]">This is a demo: your question is not kept or sent.</p> : null}

      <div className="flex flex-wrap items-center gap-5">
        <button type="submit" className="pill pill-primary" disabled={pending || !hydrated}>
          {pending ? "Sending" : "Send question"}
        </button>
        {state.status === "error" ? (
          <span ref={summary} tabIndex={-1} className="apply-err" role="alert">
            {state.message}
          </span>
        ) : null}
      </div>
    </form>
  );
}
