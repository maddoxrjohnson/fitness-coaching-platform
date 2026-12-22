"use client";

import { type Dispatch, type SetStateAction, startTransition, useActionState, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AskState } from "@/app/ask/actions";
import { failSoft } from "@/components/form/fail-soft";
import Field from "@/components/form/Field";
import Honeypot from "@/components/form/Honeypot";
import { focusFirstError, keepInTab, pick, takeKept, typedSoFar } from "@/components/form/keep-typed";
import { useHydrated } from "@/components/form/use-hydrated";
import { QUESTION_MAX } from "@/lib/questions/limits";
import { HONEYPOT, honeypotOf } from "@/lib/site/honeypot";

type Name = "name" | "email" | "body" | "callTimes";

const FIELDS: Record<Name, { label: string; hint?: string }> = {
  name: { label: "Name" },
  email: { label: "Email" },
  body: { label: "Your question", hint: `Up to ${QUESTION_MAX} characters.` },
  // As the intake's call question (callTimes, src/lib/intake/questions.ts).
  callTimes: { label: "When are you free for a call?", hint: "Days and times that suit you, with your time zone." },
};

/** The question's label while the free call box is ticked. */
const CALL_BODY_LABEL = "Your goal, and anything you'd like to know";

const NAMES = ["name", "email", "body", "callTimes"] as const;
type Values = Record<Name, string>;
const EMPTY: Values = { name: "", email: "", body: "", callTimes: "" };
const KEPT = "ask-form";

/** Which of the two pages this is, /ask?call=1 or /ask, by whether its box is drawn ticked. */
const pageOf = (call: boolean) => (call ? "call" : "question");

type Action = (prev: AskState, formData: FormData) => Promise<AskState>;

/** Shown when the call fails in the browser; differs from the server's unavailable message on purpose. */
const RELOAD_MESSAGE = "This could not be sent. Reload the page and try again.";

/**
 * Whether the free call box starts ticked once the page is ready. `pageDefault` is how the server drew it (ticked on
 * /ask?call=1), `onPage` how the box stands now (undefined when it is not in the page), and `kept` what was saved before
 * the reload a failed send asked for: its `call` is "1" or "0", and counts only on the page it was saved on. A box that
 * differs from how it was drawn was changed before the page was ready, by the visitor or by the browser restoring the
 * form, and wins; otherwise the kept value does. Null leaves the box as it is: the kept value is read once (takeKept),
 * and a second run of the effect (React's Strict Mode in development) must not undo the first.
 */
export function startTicked(pageDefault: boolean, onPage: boolean | undefined, kept: Record<string, unknown>): boolean | null {
  if (onPage !== undefined && onPage !== pageDefault) return onPage;
  if (kept.page === pageOf(pageDefault) && (kept.call === "1" || kept.call === "0")) return kept.call === "1";
  return null;
}

/** What a call that fails in the browser shows; the next press then reloads the page (failSoft). */
const NOT_SENT: AskState = { status: "error", message: RELOAD_MESSAGE, errors: {} };

type Props = { action: Action; demo: boolean; call?: boolean };

/**
 * `call` starts the free call box ticked (the page opened as /ask?call=1). Next keeps the page, with its state, when a
 * link changes only that (React Activity), so each of the two gets a form of its own: a call request opens with its box
 * ticked, and without a question's thanks or errors. Only text not sent yet goes along.
 */
export default function AskForm({ call = false, ...props }: Props) {
  const [values, setValues] = useState(EMPTY);
  return <FormFor key={pageOf(call)} {...props} call={call} values={values} setValues={setValues} />;
}

function FormFor({ action, demo, call, values, setValues }: Required<Props> & { values: Values; setValues: Dispatch<SetStateAction<Values>> }) {
  const [safeAction] = useState(() => failSoft(action, NOT_SENT));
  const [state, formAction, pending] = useActionState(safeAction, { status: "idle" } as AskState);
  // Every field lives in state (the text in AskForm's) and the form is sent from it: React resets form fields after a
  // form action, and what was typed must survive a failed attempt. The times stay there while the box is unticked, so
  // ticking it again brings them back, but are sent only while ticked.
  const [wantsCall, setWantsCall] = useState(call);
  const form = useRef<HTMLFormElement>(null);
  const summary = useRef<HTMLSpanElement>(null);
  const done = useRef<HTMLParagraphElement>(null);
  const handled = useRef<AskState | null>(null);
  const errors = state.status === "error" ? state.errors : {};
  // The button waits for hydration, as on the checkout form: before then a submit would be the browser's own, never the
  // action with BotID's headers; method="post" keeps the typed details out of the URL should one still happen.
  const hydrated = useHydrated();

  // Start from what was typed before the page was ready, or before the reload a failed send asked for.
  useLayoutEffect(() => {
    const kept = takeKept(KEPT);
    const typed = typedSoFar(form.current?.elements ?? []);
    const before = { ...pick(NAMES, kept), ...pick(NAMES, typed.text) };
    if (Object.keys(before).length) setValues((v) => ({ ...v, ...before }));
    const box = form.current?.elements.namedItem("call");
    const ticked = startTicked(call, box instanceof HTMLInputElement ? box.checked : undefined, kept);
    if (ticked !== null) setWantsCall(ticked);
    // Only once, as the page gets ready: `call` is the page's own and never changes after.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const mustReload = state.status === "error" && state.message === RELOAD_MESSAGE;
  useEffect(() => {
    if (mustReload) keepInTab(KEPT, { ...values, page: pageOf(call), call: wantsCall ? "1" : "0" });
  }, [mustReload, values, wantsCall, call]);

  // Move focus once per result: to the first field to fix after a failed attempt, to the note after a sent one.
  useEffect(() => {
    if (handled.current === state) return;
    handled.current = state;
    if (state.status === "error") focusFirstError(form.current, summary.current);
    if (state.status === "sent" || state.status === "demo") {
      setValues(EMPTY);
      done.current?.focus();
    }
  }, [state, setValues]);

  if (state.status === "sent" || state.status === "demo") {
    return (
      <p ref={done} tabIndex={-1} role="status" className="m-0 text-[length:var(--text-body-lg)]">
        {state.status === "sent"
          ? wantsCall
            ? "Thanks. I'll reply to your email myself to set up the call."
            : "Thanks. I'll reply to your email myself."
          : `Demo only: your ${wantsCall ? "request" : "question"} was not kept or sent.`}
      </p>
    );
  }

  const onSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (pending) return;
    const data = new FormData();
    data.set("name", values.name);
    data.set("email", values.email);
    data.set("body", values.body);
    if (wantsCall) {
      data.set("call", "1");
      data.set("callTimes", values.callTimes);
    }
    // The honeypot is the one field read from the page: people never see it, and bots fill it there.
    data.set(HONEYPOT, honeypotOf(new FormData(e.currentTarget)));
    startTransition(() => formAction(data));
  };

  const set = (n: Name) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setValues((v) => ({ ...v, [n]: e.target.value }));

  return (
    <form ref={form} method="post" onSubmit={onSubmit} className="flex flex-col gap-6" noValidate>
      <Field name="name" {...FIELDS.name} error={errors.name}>
        {(a) => (
          <input id={a.id} aria-describedby={a.describedBy} className="apply-input" name="name" value={values.name} onChange={set("name")} autoComplete="name" maxLength={80} required aria-invalid={a.invalid} />
        )}
      </Field>
      <Field name="email" {...FIELDS.email} error={errors.email}>
        {(a) => (
          <input id={a.id} aria-describedby={a.describedBy} className="apply-input" name="email" type="email" value={values.email} onChange={set("email")} autoComplete="email" maxLength={254} required aria-invalid={a.invalid} />
        )}
      </Field>
      <Field name="body" {...FIELDS.body} label={wantsCall ? CALL_BODY_LABEL : FIELDS.body.label} error={errors.body}>
        {(a) => (
          <textarea id={a.id} aria-describedby={a.describedBy} className="apply-input" name="body" rows={7} value={values.body} onChange={set("body")} maxLength={QUESTION_MAX} required aria-invalid={a.invalid} />
        )}
      </Field>

      <div className="flex items-center gap-3">
        <input id="call" name="call" value="1" type="checkbox" className="h-5 w-5 flex-none [accent-color:var(--color-primary)]" checked={wantsCall} onChange={(e) => setWantsCall(e.target.checked)} />
        <label htmlFor="call" className="text-[length:var(--text-body-sm)] font-medium">
          I&apos;d like a free 15-minute call
        </label>
      </div>
      {wantsCall ? (
        <Field name="callTimes" {...FIELDS.callTimes} error={errors.callTimes}>
          {(a) => (
            <textarea id={a.id} aria-describedby={a.describedBy} className="apply-input" name="callTimes" rows={3} value={values.callTimes} onChange={set("callTimes")} maxLength={QUESTION_MAX} required aria-invalid={a.invalid} />
          )}
        </Field>
      ) : null}

      <Honeypot />

      {demo ? <p className="m-0 text-[length:var(--text-body-sm)] text-[var(--color-text-muted)]">This is a demo: your {wantsCall ? "request" : "question"} is not kept or sent.</p> : null}

      <div className="flex flex-wrap items-center gap-5">
        <button type="submit" className="pill pill-primary" disabled={pending || !hydrated}>
          {pending ? "Sending" : wantsCall ? "Send request" : "Send question"}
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
