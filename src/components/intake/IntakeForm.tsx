"use client";

import { type ReactNode, startTransition, useActionState, useEffect, useLayoutEffect, useRef, useState } from "react";
import { unstable_isUnrecognizedActionError, unstable_rethrow } from "next/navigation";
import type { IntakeState } from "@/app/intake/actions";
import { focusFirstError, forgetKept, openedAfresh, typedSoFar } from "@/components/form/keep-typed";
import { useHydrated } from "@/components/form/use-hydrated";
import { forgetWhenOver, keepDraft, readDraft, resultIsOver, type Values, withTyped } from "@/components/intake/draft";
import AskLine from "@/components/site/AskLine";
import { INTAKE_DONE } from "@/lib/intake/done-text";
import { FIX_ANSWERS, intakeFormData } from "@/lib/intake/form-data";
import { datePartNames, type Question, STEPS } from "@/lib/intake/questions";
import { type IntakeErrors, validateIntake } from "@/lib/intake/validate";
import { QuestionField, WaiverFields } from "./fields";
import { answersFrom, firstStepWithError, nextStep, progress, questionsOn, rawOf } from "./steps";

/** No answer yet. Only this very object means so: until the form has an answer, the draft in the tab is left alone. */
const NONE: Values = {};

type Action = (prev: IntakeState, formData: FormData) => Promise<IntakeState>;

/** The form's state before any send. One object for the page's life: useActionState gives back the very one it was given. */
const IDLE: IntakeState = { status: "idle" };

/** Shown when the call fails in the browser; the server's own message (actions.ts) is for a failed save. */
export const NOT_SENT_MESSAGE = "Your answers did not send. Check your connection, wait a minute, then press Submit again. Nothing you typed is lost.";

/** Shown when the site was updated since the page loaded and no longer knows its form: sending again can never work. */
export const OLD_PAGE_MESSAGE = "This page is out of date, so your answers did not send. Copy your longer answers somewhere safe, then reload this page: your answers should still be here. Sign the waiver again and press Submit.";

/**
 * The action, with a call that fails in the browser (the network down, the firewall's rate limit) turned into a message,
 * so the page keeps the answers instead of showing an error page. Unlike the checkout's failSoft
 * (src/components/form/fail-soft.ts) the next press simply sends again: there is no BotID script here to get stuck on,
 * and a reload loses the waiver's signature. If the first send did arrive and only its answer was lost, the second finds
 * the intake saved and the form closes as received. A page from before a release, past Vercel's Skew Protection, is the
 * one failure a second press cannot fix, so it says to reload.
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
  /** The renewing plan's portal line, shown where the page shows it: after a send, or when the link closed as sent or
   * as a returning client's. */
  portal?: ReactNode;
  /** The newest year the date of birth's year menu offers (latestDate's year, read by the page). */
  thisYear: number;
}) {
  const [safeAction] = useState(() => forgetWhenOver(failSoft(action), draftKey));
  const [state, formAction, pending] = useActionState(safeAction, IDLE);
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
  const stepHeading = useRef<HTMLHeadingElement>(null);
  // The form is asked a page at a time (STEPS); every answer stays in `values` whichever page shows.
  const [step, setStep] = useState(() => (state.status === "error" ? Math.max(0, firstStepWithError(state.errors)) : 0));
  // The marks on the fields: a send's result, or a page's own check when Next or Submit is pressed (nextStep). A field's
  // mark goes as soon as it is changed.
  const [errors, setErrors] = useState<IntakeErrors>(() => (state.status === "error" ? state.errors : {}));
  const [message, setMessage] = useState<string | null>(() => (state.status === "error" ? state.message : null));
  // Counts the messages shown, so the same words said again are a new alert, read out again.
  const [said, setSaid] = useState(0);
  // Each new result is taken in as it renders, so a send's marks show on the earliest page with one, ready for the focus.
  // It starts as the first state (taken in above), so the first render updates nothing.
  const [seen, setSeen] = useState(state);
  if (seen !== state) {
    setSeen(state);
    if (state.status === "error") {
      setErrors(state.errors);
      setMessage(state.message);
      setSaid((n) => n + 1);
      const first = firstStepWithError(state.errors);
      if (first >= 0) setStep(first);
    }
  }
  // Where the focus goes after the next render: the first field to fix, or the heading of a page just moved to.
  const focusNext = useRef<"error" | "heading" | null>(null);
  // When the page showing was moved to, so a double click on Next does not press the Submit that takes its place.
  const shownAt = useRef(0);
  // The button waits for hydration (as CheckoutForm and AskForm): before it, a press would be the browser's own submit,
  // which never reaches the action (no token in the body) and loses the answers. method="post" below keeps the answers
  // out of the URL should a native submit still happen (an extension calling form.submit(), say).
  const hydrated = useHydrated();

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

  useEffect(() => {
    const to = focusNext.current;
    focusNext.current = null;
    if (to === "error") focusFirstError(form.current, null);
    if (to === "heading") {
      shownAt.current = Date.now();
      stepHeading.current?.focus({ preventScroll: true });
      form.current?.scrollIntoView({ block: "start" });
    }
  });

  // Move focus once per result: to the first answer to fix after a failed attempt, to the new heading once sent or closed.
  useEffect(() => {
    if (handled.current === state) return;
    handled.current = state;
    if (state.status === "error") focusFirstError(form.current, summary.current);
    if (state.status === "closed" || state.status === "sent") note.current?.focus();
  }, [state]);

  const last = step === STEPS.length - 1;
  // A press just after the page changed is the second half of a double press on the button that changed it.
  const tooSoon = () => Date.now() - shownAt.current < 500;
  const goTo = (to: number) => {
    setStep(to);
    setMessage(null);
    focusNext.current = "heading";
  };
  /** Shows the marks of the browser's own check, with the summary a send's errors get, said again each time. */
  const showErrors = (found: IntakeErrors) => {
    setErrors(found);
    setMessage(FIX_ANSWERS);
    setSaid((n) => n + 1);
    focusNext.current = "error";
  };
  const onNext = () => {
    const r = nextStep(step, rawOf(values, agree, signedName), new Date(), errors);
    if (r.step === step) showErrors(r.errors);
    else {
      setErrors(r.errors);
      goTo(r.step);
    }
  };

  const onSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (tooSoon()) return;
    // Enter in a field, or Next, on any page but the last.
    if (!last) return onNext();
    if (pending) return;
    // Checked here first, as each page was: anything to fix shows on its page without a send. The server checks again.
    const checked = validateIntake(rawOf(values, agree, signedName), new Date());
    if (!checked.ok) {
      showErrors(checked.errors);
      const first = firstStepWithError(checked.errors);
      if (first >= 0 && first !== step) setStep(first);
      return;
    }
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

  /**
   * Takes the mark off a field once it is changed: `name`, and its question `id` (a date's message stays while another of
   * its menus is still marked). Other fields keep theirs until the next check.
   */
  const unmark = (name: string, id = name) =>
    setErrors((e) => {
      if (!(name in e) && !(id in e)) return e;
      const next = { ...e };
      delete next[name];
      if (id === name || !Object.values(datePartNames(id)).some((n) => n in next)) delete next[id];
      return next;
    });
  const answer = (q: Question, name: string, value: string) => {
    unmark(name, q.id);
    setValues((v) => ({ ...v, [name]: value }));
  };
  const toggle = (q: Question, value: string, on: boolean) => {
    unmark(q.id);
    setValues((v) => {
      const now = Array.isArray(v[q.id]) ? (v[q.id] as string[]) : [];
      return { ...v, [q.id]: on ? [...now, value] : now.filter((x) => x !== value) };
    });
  };

  const percent = progress(values, agree, signedName);

  return (
    <>
      {intro}
      {/* scroll-mt: moving to a page scrolls here, leaving some room above the step's heading. */}
      <form ref={form} method="post" onSubmit={onSubmit} className="flex scroll-mt-8 flex-col gap-6" noValidate>
        <div className="flex flex-col gap-2">
          <h2 ref={stepHeading} tabIndex={-1} id="intake-step" className="m-0 text-[length:var(--text-body-lg)] font-medium">
            Step {step + 1} of {STEPS.length} · {STEPS[step].title}
          </h2>
          <div
            className="intake-progress"
            role="progressbar"
            aria-label="Required answers filled in"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            aria-valuetext={`${percent}% of required answers filled in`}
          >
            <span style={{ width: `${percent}%` }} />
          </div>
        </div>

        {questionsOn(step, values).map((q) => (
          <QuestionField key={q.id} q={q} values={values} errors={errors} thisYear={thisYear} onAnswer={answer} onToggle={toggle} />
        ))}

        {last ? (
          <WaiverFields
            waiver={waiver}
            agree={agree}
            signedName={signedName}
            errors={errors}
            onAgree={(on) => {
              unmark("agree");
              setAgree(on);
            }}
            onSign={(name) => {
              unmark("signedName");
              setSignedName(name);
            }}
          />
        ) : null}

        <div className="flex flex-wrap items-center gap-5">
          {/* The main button first, so it stays put from page to page; a double press on it is caught (tooSoon). Next
              is a submit button too, so Enter in a field moves on (onSubmit). */}
          {last ? (
            <button key="submit" type="submit" className="pill pill-primary" disabled={pending || !hydrated}>
              {pending ? "Sending" : "Submit"}
            </button>
          ) : (
            <button key="next" type="submit" className="pill pill-primary" disabled={!hydrated}>
              Next
            </button>
          )}
          {step > 0 ? (
            <button type="button" className="cursor-pointer text-[length:var(--text-body)] underline underline-offset-4" onClick={() => tooSoon() || goTo(step - 1)}>
              Back
            </button>
          ) : null}
          {message ? (
            <span key={said} ref={summary} tabIndex={-1} className="apply-err" role="alert">
              {message}
            </span>
          ) : null}
        </div>
      </form>
    </>
  );
}
