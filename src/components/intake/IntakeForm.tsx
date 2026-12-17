"use client";

import { type ReactNode, startTransition, useActionState, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { IntakeState } from "@/app/intake/actions";
import { INTAKE_DONE } from "@/lib/intake/done-text";
import { intakeFormData } from "@/lib/intake/form-data";
import { LONG_MAX, type Question, QUESTIONS_V1, SHORT_MAX } from "@/lib/intake/questions";

const noSubscribe = () => () => {};

type Values = Record<string, string | string[]>;

const hintClass = "text-[length:var(--text-caption)] font-medium text-[var(--color-text-muted)]";
const labelClass = "text-[length:var(--text-body-sm)] font-medium";
const tick = "h-5 w-5 flex-none [accent-color:var(--color-primary)]";

export default function IntakeForm({
  action,
  token,
  waiver,
  waiverVersion: shownVersion,
  waiverSha256: shownSha256,
  intro,
  portal,
}: {
  action: (prev: IntakeState, formData: FormData) => Promise<IntakeState>;
  token: string;
  /** The exact waiver text being signed. */
  waiver: string;
  /** Its version, sent back so the server can refuse a signature of a text that has since changed. */
  waiverVersion: number;
  /** The SHA-256 of that exact text, sent back too, so a text changed without a new version is refused as well. */
  waiverSha256: string;
  /** The page's heading and opening words, shown with the form; once it is sent (or the link closes) a heading that
   * says so takes their place, so the page never says "Tell me about you" above "Received". */
  intro: ReactNode;
  /** The monthly plan's portal line, shown where the page shows it: after a send, or when the link closed as sent or
   * as a returning client's. */
  portal?: ReactNode;
}) {
  const [state, formAction, pending] = useActionState(action, { status: "idle" } as IntakeState);
  // Every answer lives in state and the form is sent from it: React resets form fields after a form action, and what
  // was typed must survive a failed attempt.
  const [values, setValues] = useState<Values>({});
  const [agree, setAgree] = useState(false);
  const [signedName, setSignedName] = useState("");
  // Fixed for the life of the page: the version and hash of the text this visitor was shown.
  const [waiverVersion] = useState(String(shownVersion));
  const [waiverSha256] = useState(shownSha256);
  const summary = useRef<HTMLSpanElement>(null);
  const note = useRef<HTMLHeadingElement>(null);
  const handled = useRef<IntakeState | null>(null);
  const errors = state.status === "error" ? state.errors : {};
  // The button waits for hydration (as CheckoutForm and AskForm): before it, a press would be the browser's own submit,
  // which never reaches the action (no token in the body) and loses the answers. method="post" below keeps the answers
  // out of the URL should a native submit still happen (an extension calling form.submit(), say).
  const hydrated = useSyncExternalStore(noSubscribe, () => true, () => false);

  // Move focus once per result: to the error summary after a failed attempt, to the new heading once sent or closed.
  useEffect(() => {
    if (handled.current === state) return;
    handled.current = state;
    if (state.status === "error") summary.current?.focus();
    if (state.status === "closed" || state.status === "sent") note.current?.focus();
  }, [state]);

  const onSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (pending) return;
    const data = intakeFormData({ token, values, agree, signedName, waiverVersion, waiverSha256 });
    startTransition(() => formAction(data));
  };

  if (state.status === "closed" || state.status === "sent") {
    const done = INTAKE_DONE[state.status === "sent" ? (state.waitlisted ? "waitlisted" : "submitted") : state.state];
    // Focus lands on the heading, which names the text below as its description, so a screen reader reads both.
    return (
      <>
        <h1 ref={note} tabIndex={-1} aria-describedby="intake-done-text" className="display display-md m-0">
          {done.heading}
        </h1>
        <p id="intake-done-text" className="m-0 text-[length:var(--text-body-lg)] text-[var(--color-text-muted)]">
          {done.text}
        </p>
        {done.portal ? portal : null}
      </>
    );
  }

  const setText = (id: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setValues((v) => ({ ...v, [id]: e.target.value }));
  const toggle = (id: string, value: string, on: boolean) =>
    setValues((v) => {
      const now = Array.isArray(v[id]) ? (v[id] as string[]) : [];
      return { ...v, [id]: on ? [...now, value] : now.filter((x) => x !== value) };
    });

  const describedBy = (q: Question) => [q.hint ? `${q.id}-hint` : null, errors[q.id] ? `${q.id}-err` : null].filter(Boolean).join(" ") || undefined;
  const title = (q: Question) => (
    <>
      {q.label}
      {q.required ? null : <span className="font-normal text-[var(--color-text-muted)]"> (optional)</span>}
    </>
  );
  const after = (q: Question) => (
    <>
      {errors[q.id] ? (
        <span id={`${q.id}-err`} className="apply-err">
          {errors[q.id]}
        </span>
      ) : null}
    </>
  );
  const hint = (q: Question) =>
    q.hint ? (
      <span id={`${q.id}-hint`} className={hintClass}>
        {q.hint}
      </span>
    ) : null;

  const field = (q: Question) => {
    const invalid = errors[q.id] ? true : undefined;
    if (q.kind === "long" || q.kind === "short") {
      const common = {
        id: q.id,
        name: q.id,
        className: "apply-input",
        value: typeof values[q.id] === "string" ? (values[q.id] as string) : "",
        onChange: setText(q.id),
        maxLength: q.kind === "long" ? LONG_MAX : SHORT_MAX,
        required: q.required,
        "aria-invalid": invalid,
        "aria-describedby": describedBy(q),
      };
      return (
        <div key={q.id} className="flex flex-col gap-1.5">
          <label htmlFor={q.id} className={labelClass}>
            {title(q)}
          </label>
          {hint(q)}
          {q.kind === "long" ? <textarea {...common} rows={4} /> : <input {...common} />}
          {after(q)}
        </div>
      );
    }
    const options = "options" in q ? q.options : [];
    const picked = values[q.id];
    return (
      <fieldset key={q.id} className="m-0 flex flex-col gap-1.5 border-0 p-0" aria-describedby={describedBy(q)}>
        <legend className={`${labelClass} mb-1.5 p-0`}>{title(q)}</legend>
        {hint(q)}
        <div className="flex flex-wrap gap-x-5 gap-y-2">
          {options.map((o) => {
            const id = `${q.id}-${o.value}`;
            const checked = q.kind === "multi" ? Array.isArray(picked) && picked.includes(o.value) : picked === o.value;
            return (
              <span key={o.value} className="flex items-center gap-2">
                <input
                  id={id}
                  type={q.kind === "multi" ? "checkbox" : "radio"}
                  name={q.id}
                  value={o.value}
                  className={tick}
                  checked={checked}
                  onChange={(e) => (q.kind === "multi" ? toggle(q.id, o.value, e.target.checked) : setValues((v) => ({ ...v, [q.id]: o.value })))}
                  aria-invalid={invalid}
                  required={q.kind === "choice" && q.required}
                />
                <label htmlFor={id} className="text-[length:var(--text-body-sm)]">
                  {o.label}
                </label>
              </span>
            );
          })}
        </div>
        {after(q)}
      </fieldset>
    );
  };

  return (
    <>
      {intro}
      <form method="post" onSubmit={onSubmit} className="flex flex-col gap-6" noValidate>
        {QUESTIONS_V1.map(field)}

        <section className="flex flex-col gap-4" aria-labelledby="waiver-title">
          <h2 id="waiver-title" className="m-0 text-[length:var(--text-body-lg)] font-medium">
            Health waiver
          </h2>
          <p className="m-0 text-[length:var(--text-body-sm)] text-[var(--color-text-muted)]">{waiver}</p>
          <div className="flex flex-col gap-1.5">
            <div className="flex items-start gap-3">
              <input
                id="agree"
                type="checkbox"
                className={`mt-1 ${tick}`}
                checked={agree}
                onChange={(e) => setAgree(e.target.checked)}
                required
                aria-invalid={errors.agree ? true : undefined}
                aria-describedby={errors.agree ? "agree-err" : undefined}
              />
              <label htmlFor="agree" className="text-[length:var(--text-body-sm)]">
                I have read and agree to this waiver
              </label>
            </div>
            {errors.agree ? (
              <span id="agree-err" className="apply-err">
                {errors.agree}
              </span>
            ) : null}
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="signedName" className={labelClass}>
              Type your full name to sign
            </label>
            <input
              id="signedName"
              name="signedName"
              className="apply-input"
              value={signedName}
              onChange={(e) => setSignedName(e.target.value)}
              autoComplete="name"
              maxLength={80}
              required
              aria-invalid={errors.signedName ? true : undefined}
              aria-describedby={errors.signedName ? "signedName-err" : undefined}
            />
            {errors.signedName ? (
              <span id="signedName-err" className="apply-err">
                {errors.signedName}
              </span>
            ) : null}
          </div>
        </section>

        <div className="flex flex-wrap items-center gap-5">
          <button type="submit" className="pill pill-primary" disabled={pending || !hydrated}>
            {pending ? "Sending" : "Submit"}
          </button>
          {state.status === "error" ? (
            <span ref={summary} tabIndex={-1} className="apply-err" role="alert">
              {state.message}
            </span>
          ) : null}
        </div>
      </form>
    </>
  );
}
