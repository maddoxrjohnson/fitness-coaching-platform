"use client";

import { startTransition, useActionState, useEffect, useId, useRef, useState } from "react";
import { type BringInFormState, convertSheetAction, trialCopyAction } from "@/app/app/bring-in-actions";
import { IDLE, Outcome, checkedClean, stepForm, useFocusOnAnswer } from "./step-bits";

/**
 * Whether Apply may open: the latest answer is a clean Check, and the trial copy made after that same Check (`trialOf`)
 * passed. A new Check is a new answer, so an older copy no longer counts.
 */
export function trialPassedSince(check: BringInFormState, trial: BringInFormState, trialOf: BringInFormState | null): boolean {
  return checkedClean(check) && trialOf === check && trial.status === "done" && trial.mode === "copy" && trial.result?.ok === true;
}

/**
 * Convert the sheet: Check, then Make a trial copy (a private copy, converted and read back as Apply would, for the coach
 * to look at and trash), then Apply to the client's own sheet behind a confirm. The trial copy opens after a clean Check
 * on this page; Apply only after a trial copy that passed, made since that Check (a new Check asks for a new copy).
 */
export default function ConvertStep({ clientId, ready }: { clientId: string; ready: boolean }) {
  const [state, formAction, pending] = useActionState(convertSheetAction, IDLE);
  const [trial, trialAction, copying] = useActionState(trialCopyAction, IDLE);
  const [pressed, setPressed] = useState<"check" | "save" | null>(null);
  // The Check the latest trial copy was made after; a new Check's answer is a new object, so it no longer matches.
  const [trialOf, setTrialOf] = useState<BringInFormState | null>(null);
  const [confirming, setConfirming] = useState(false);
  const checkRef = useRef<HTMLButtonElement>(null);
  const copyRef = useRef<HTMLButtonElement>(null);
  const applyRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLParagraphElement>(null);
  const outcomeRef = useRef<HTMLDivElement>(null);
  const trialRef = useRef<HTMLDivElement>(null);
  const copyLinkRef = useRef<HTMLAnchorElement>(null);
  const confirmId = useId();
  const hintId = useId();
  const busy = pending || copying;
  const clean = checkedClean(state);
  const trialPassed = trialPassedSince(state, trial, trialOf);
  const canApply = trialPassed && !busy;

  const run = (mode: "check" | "save") => {
    setPressed(mode);
    setConfirming(false);
    startTransition(() => formAction(stepForm(clientId, mode)));
    outcomeRef.current?.focus();
  };
  const makeCopy = () => {
    setConfirming(false);
    setTrialOf(state);
    startTransition(() => trialAction(stepForm(clientId, "copy")));
    trialRef.current?.focus();
  };
  const cancel = () => {
    setConfirming(false);
    applyRef.current?.focus();
  };
  useFocusOnAnswer(state, () => (clean ? copyRef.current : checkRef.current), outcomeRef);
  // The copy's answer has its link in it, so focus goes there.
  useFocusOnAnswer(trial, () => copyLinkRef.current, trialRef);
  useEffect(() => {
    if (confirming) confirmRef.current?.focus();
  }, [confirming]);
  const wasReady = useRef(ready);
  useEffect(() => {
    if (wasReady.current && !ready && document.activeElement === document.body) outcomeRef.current?.focus();
    wasReady.current = ready;
  }, [ready]);

  const copy = trial.status === "done" && !copying ? trial.copy : null;
  const hint = busy ? null : !clean ? "The trial copy opens after a clean Check." : !trialPassed ? "Make a trial copy and look at every tab first." : null;

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {ready ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <button ref={checkRef} type="button" className="dash-btn dash-btn-ghost" disabled={busy} onClick={() => run("check")}>
            {pending && pressed === "check" ? "Checking…" : "Check"}
          </button>
          <button ref={copyRef} type="button" className="dash-btn dash-btn-ghost" disabled={busy || !clean} aria-describedby={!clean && hint ? hintId : undefined} onClick={makeCopy}>
            {copying ? "Making the copy…" : "Make a trial copy"}
          </button>
          <button
            ref={applyRef}
            type="button"
            className="dash-btn dash-btn-primary"
            disabled={!canApply}
            aria-describedby={hint ? hintId : undefined}
            aria-expanded={confirming}
            aria-controls={confirming ? confirmId : undefined}
            onClick={() => setConfirming(true)}
          >
            {pending && pressed === "save" ? "Applying…" : "Apply"}
          </button>
          {hint ? (
            <span id={hintId} className="dash-muted text-[13px]">
              {hint}
            </span>
          ) : null}
        </div>
      ) : null}

      {ready && confirming && canApply ? (
        <div
          id={confirmId}
          className="dash-panel flex flex-col gap-3 p-4"
          role="group"
          aria-label="Confirm Apply"
          onKeyDown={(e) => {
            if (e.key === "Escape") cancel();
          }}
        >
          <p ref={confirmRef} tabIndex={-1} className="m-0 text-[14px] font-semibold outline-offset-4">
            Apply converts the client&apos;s own sheet.
          </p>
          <ul className="m-0 list-disc space-y-1 pl-5 text-[14px]">
            <li>It deletes the Coaching and Food Menu tabs from the real sheet.</li>
            <li>A backup of the Coaching tab&apos;s values and formulas is kept in the app.</li>
            <li>The sheet&apos;s Version history in Google Sheets is the full restore.</li>
          </ul>
          <div className="flex flex-wrap gap-3">
            <button type="button" className="dash-btn dash-btn-danger" onClick={() => run("save")}>
              Apply to the sheet
            </button>
            <button type="button" className="dash-btn dash-btn-ghost" onClick={cancel}>
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      <Outcome
        state={state}
        pending={pending}
        pendingText={pressed === "save" ? "Applying to the client's sheet…" : "Checking…"}
        outcomeRef={outcomeRef}
        label="Outcome of the conversion"
      />

      <div className="flex min-w-0 flex-col gap-3">
        {trial.status !== "idle" || copying ? <h3 className="m-0 text-[14px] font-semibold">Trial copy</h3> : null}
        <Outcome state={trial} pending={copying} pendingText="Making the trial copy…" outcomeRef={trialRef} label="Outcome of the trial copy" />
        {copy ? (
          <div className="flex flex-col gap-1 text-[14px]">
            <a ref={copyLinkRef} className="underline underline-offset-4 [overflow-wrap:anywhere]" href={copy.url} target="_blank" rel="noreferrer">
              Open the trial copy &ldquo;{copy.name}&rdquo; (opens in a new tab)
            </a>
            {copy.private ? (
              <p className="dash-muted m-0 text-[13px]">Open every tab, then trash the copy yourself. It is in the private folder and not shared.</p>
            ) : (
              <p className="dash-err m-0">It may be shared: delete it now.</p>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
