"use client";

import { type ReactNode, startTransition, useActionState, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { unstable_isUnrecognizedActionError, unstable_rethrow } from "next/navigation";
import type { IntakeState } from "@/app/intake/actions";
import { focusFirstError, forgetKept, openedAfresh, typedSoFar } from "@/components/form/keep-typed";
import { forgetWhenOver, keepDraft, readDraft, resultIsOver, type Values, withTyped } from "@/components/intake/draft";
import AskLine from "@/components/site/AskLine";
import { INTAKE_DONE } from "@/lib/intake/done-text";
import { intakeFormData } from "@/lib/intake/form-data";
import { MONTHS } from "@/lib/intake/dates";
import { DATE_PARTS, datePartNames, type DatePart, LONG_MAX, MAX_AGE_YEARS, type Option, type Question, QUESTIONS, SHORT_MAX } from "@/lib/intake/questions";

const noSubscribe = () => () => {};

/** No answer yet. Only this very object means so: until the form has an answer, the draft in the tab is left alone. */
const NONE: Values = {};

/** What a question's field says under its label: its own hint, and the limit of a long answer, which the field cuts off. */
const hintOf = (q: Question) => [q.hint, q.kind === "long" ? `Up to ${LONG_MAX} characters.` : null].filter(Boolean).join(" ");

const hintClass = "text-[length:var(--text-caption)] font-medium text-[var(--color-text-muted)]";
const labelClass = "text-[length:var(--text-body-sm)] font-medium";
const tick = "h-5 w-5 flex-none [accent-color:var(--color-primary)]";

const DATE_PART_LABEL: Record<DatePart, string> = { month: "Month", day: "Day", year: "Year" };
/** Short names ("Sep"): a full "September" does not fit beside the day and year on a 320 px phone. */
const MONTH_OPTIONS: Option[] = MONTHS.map((name, i) => ({ value: String(i + 1), label: name.slice(0, 3) }));
const DAY_OPTIONS: Option[] = Array.from({ length: 31 }, (_, i) => ({ value: String(i + 1), label: String(i + 1) }));

/** Answers as the form keeps them, from what was already in the page's fields. */
export function answersFrom({ text, ticked }: ReturnType<typeof typedSoFar>): Values {
  const out: Values = {};
  for (const q of QUESTIONS) {
    if (q.kind === "date") {
      for (const name of Object.values(datePartNames(q.id))) if (text[name]) out[name] = text[name];
    } else if (q.kind === "long" || q.kind === "short") {
      if (text[q.id]) out[q.id] = text[q.id];
    } else if (ticked[q.id]) {
      out[q.id] = q.kind === "multi" ? ticked[q.id] : ticked[q.id][0];
    }
  }
  return out;
}

type Action = (prev: IntakeState, formData: FormData) => Promise<IntakeState>;

/** Shown when the call fails in the browser; the server's own message (actions.ts) is for a failed save. */
export const NOT_SENT_MESSAGE = "Your answers did not send. Check your connection, wait a minute, then press Submit again. Nothing you typed is lost.";

/** Shown when the site was updated since the page loaded and no longer knows its form: sending again can never work. */
export const OLD_PAGE_MESSAGE = "This page is out of date, so your answers did not send. Copy your longer answers somewhere safe, then reload this page: your answers should still be here. Sign the waiver again and press Submit.";

/**
 * The action, with a call that fails in the browser (the network down, the firewall's rate limit) turned into a message,
 * so the page keeps the answers instead of showing an error page. Unlike CheckoutForm's failSoft the next press simply
 * sends again: there is no BotID script here to get stuck on, and a reload loses the waiver's signature. If the first send did
 * arrive and only its answer was lost, the second finds the intake saved and the form closes as received. A page from
 * before a release, past Vercel's Skew Protection, is the one failure a second press cannot fix, so it says to reload.
 */
export function failSoft(action: Action): Action {
  return async (prev, formData) => {
    try {
      return await action(prev, formData);
    } catch (err) {
      unstable_rethrow(err);
      return { status: "error", message: unstable_isUnrecognizedActionError(err) ? OLD_PAGE_MESSAGE : NOT_SENT_MESSAGE, errors: {} };
    }
  };
}

export default function IntakeForm({
  action,
  token,
  draftKey,
  waiver,
  waiverVersion: shownVersion,
  waiverSha256: shownSha256,
  intro,
  portal,
  thisYear,
}: {
  action: Action;
  token: string;
  /** What this tab keeps the unsent answers under (intakeDraftKey). */
  draftKey: string;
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
  /** The newest year the date of birth's year menu offers (latestDate's year, read by the page). */
  thisYear: number;
}) {
  const [safeAction] = useState(() => forgetWhenOver(failSoft(action), draftKey));
  const [state, formAction, pending] = useActionState(safeAction, { status: "idle" } as IntakeState);
  // Every answer lives in state and the form is sent from it: React resets form fields after a form action, and what
  // was typed must survive a failed attempt.
  const [values, setValues] = useState<Values>(NONE);
  const [agree, setAgree] = useState(false);
  const [signedName, setSignedName] = useState("");
  // Fixed for the life of the page: the version and hash of the text this visitor was shown.
  const [waiverVersion] = useState(String(shownVersion));
  const [waiverSha256] = useState(shownSha256);
  const form = useRef<HTMLFormElement>(null);
  const summary = useRef<HTMLSpanElement>(null);
  const note = useRef<HTMLHeadingElement>(null);
  const handled = useRef<IntakeState | null>(null);
  const errors = state.status === "error" ? state.errors : {};
  // The button waits for hydration (as CheckoutForm and AskForm): before it, a press would be the browser's own submit,
  // which never reaches the action (no token in the body) and loses the answers. method="post" below keeps the answers
  // out of the URL should a native submit still happen (an extension calling form.submit(), say).
  const hydrated = useSyncExternalStore(noSubscribe, () => true, () => false);

  // Start from the answers this tab kept before a reload, and what was filled in before the page was ready.
  // The waiver's tick and signature are never taken from an earlier load (Back, a reload): its text may have changed since.
  useLayoutEffect(() => {
    const typed = typedSoFar(form.current?.elements ?? []);
    const before = withTyped(readDraft(draftKey, thisYear), answersFrom(typed));
    if (Object.keys(before).length) setValues((v) => ({ ...v, ...before }));
    if (!openedAfresh()) return;
    if (typed.ticked.agree) setAgree(true);
    if (typed.text.signedName) setSignedName(typed.text.signedName);
  }, [draftKey, thisYear]);

  // Keep the answers in this tab until they are sent or the link is closed. forgetWhenOver removes them too; this also
  // covers what was typed while the form was sending.
  const over = resultIsOver(state);
  useEffect(() => {
    if (over) forgetKept(draftKey);
    else if (values !== NONE) keepDraft(draftKey, values);
  }, [draftKey, values, over]);

  // Move focus once per result: to the first answer to fix after a failed attempt, to the new heading once sent or closed.
  useEffect(() => {
    if (handled.current === state) return;
    handled.current = state;
    if (state.status === "error") focusFirstError(form.current, summary.current);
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
        {done.ask ? <AskLine /> : null}
      </>
    );
  }

  const setText = (id: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setValues((v) => ({ ...v, [id]: e.target.value }));
  const toggle = (id: string, value: string, on: boolean) =>
    setValues((v) => {
      const now = Array.isArray(v[id]) ? (v[id] as string[]) : [];
      return { ...v, [id]: on ? [...now, value] : now.filter((x) => x !== value) };
    });

  const describedBy = (q: Question) => [hintOf(q) ? `${q.id}-hint` : null, errors[q.id] ? `${q.id}-err` : null].filter(Boolean).join(" ") || undefined;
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
    hintOf(q) ? (
      <span id={`${q.id}-hint`} className={hintClass}>
        {hintOf(q)}
      </span>
    ) : null;

  const field = (q: Question) => {
    const invalid = errors[q.id] ? true : undefined;
    if (q.kind === "date") {
      const names = datePartNames(q.id);
      const options: Record<DatePart, Option[]> = {
        month: MONTH_OPTIONS,
        day: DAY_OPTIONS,
        year: Array.from({ length: MAX_AGE_YEARS + 1 }, (_, i) => ({ value: String(thisYear - i), label: String(thisYear - i) })),
      };
      // The send's result names the menus at fault (validate.ts), so the focus lands on the first of them; the marks stay
      // as that result left them until the next send.
      const bad = (p: DatePart) => (errors[names[p]] ? true : undefined);
      return (
        <fieldset key={q.id} className="m-0 flex flex-col gap-1.5 border-0 p-0" aria-describedby={describedBy(q)}>
          <legend className={`${labelClass} mb-1.5 p-0`}>{title(q)}</legend>
          {hint(q)}
          {/* Month widest, for its placeholder; at 320 px each menu just fits its widest text. */}
          <div className="grid max-w-[360px] grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1.15fr)] gap-1">
            {DATE_PARTS.map((p) => (
              <select
                key={p}
                id={names[p]}
                name={names[p]}
                className="apply-input date-menu"
                aria-label={DATE_PART_LABEL[p]}
                autoComplete={`bday-${p}`}
                value={typeof values[names[p]] === "string" ? (values[names[p]] as string) : ""}
                onChange={(e) => setValues((v) => ({ ...v, [names[p]]: e.target.value }))}
                required={q.required}
                aria-invalid={bad(p)}
              >
                <option value="">{DATE_PART_LABEL[p]}</option>
                {options[p].map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            ))}
          </div>
          {after(q)}
        </fieldset>
      );
    }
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
      <form ref={form} method="post" onSubmit={onSubmit} className="flex flex-col gap-6" noValidate>
        {QUESTIONS.map(field)}

        <section className="flex flex-col gap-4" aria-labelledby="waiver-title">
          <h2 id="waiver-title" className="m-0 text-[length:var(--text-body-lg)] font-medium">
            Health waiver
          </h2>
          <p className="m-0 text-[length:var(--text-body-sm)] text-[var(--color-text-muted)]">{waiver}</p>
          <div className="flex flex-col gap-1.5">
            <div className="flex items-start gap-3">
              <input
                id="agree"
                name="agree"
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
