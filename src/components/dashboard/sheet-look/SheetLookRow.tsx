"use client";

import { type RefObject, startTransition, useActionState, useId, useRef, useState } from "react";
import { type SheetLookFormState, type SheetLookMode, sheetLookAction } from "@/app/app/sheet-look-actions";
import type { SheetLookRow as Row } from "@/lib/sheet-look/steps";
import { useOnChange } from "../use-on-change";
import LookResultView from "./LookResultView";

const IDLE: SheetLookFormState = { status: "idle" };

/** A Check that found nothing outside the mapping and something to restyle. */
const checkedClean = (state: SheetLookFormState) =>
  state.status === "done" && state.mode === "check" && state.outcome?.ok === true && state.outcome.plan?.unmapped.length === 0 && state.outcome.plan.requests > 0;

/** A trial copy made after this Check (`trialOf` is the Check the latest copy came after) that did not pass. */
const copyFailedSince = (check: SheetLookFormState, trial: SheetLookFormState, trialOf: SheetLookFormState | null) =>
  trialOf === check && (trial.status === "error" || (trial.status === "done" && trial.outcome?.ok === false));

/**
 * Whether Restyle may open: the latest Check on this row passed, no Restyle has been pressed since it (`restyleOf` is
 * the Check the latest Restyle came after; a new Check is a new answer, so it no longer matches), and no trial copy made
 * since it failed. A passing copy is not required.
 */
export const restyleOpen = (check: SheetLookFormState, restyleOf: SheetLookFormState | null, trial: SheetLookFormState = IDLE, trialOf: SheetLookFormState | null = null) =>
  checkedClean(check) && restyleOf !== check && !copyFailedSince(check, trial, trialOf);

function lookForm(row: string, mode: SheetLookMode): FormData {
  const data = new FormData();
  data.set("row", row);
  data.set("mode", mode);
  return data;
}

/** One press's answer: what it is doing while it runs, then its sentence (a refusal or failure as an alert), then its report. */
function Answer({ state, pending, pendingText, outcomeRef, label }: { state: SheetLookFormState; pending: boolean; pendingText: string; outcomeRef: RefObject<HTMLDivElement | null>; label: string }) {
  const shown = !pending && state.status !== "idle";
  const failed = state.status === "error" || state.outcome?.ok === false;
  const copy = shown ? state.outcome?.copy : undefined;
  return (
    <div ref={outcomeRef} tabIndex={-1} role="group" aria-label={label} className="flex min-w-0 flex-col gap-3 outline-offset-4">
      <div aria-live="polite" aria-atomic="true">
        {pending ? <p className="dash-muted m-0 text-[14px]">{pendingText}</p> : null}
        {shown && state.message && !failed ? <p className="m-0 text-[14px] font-semibold">{state.message}</p> : null}
      </div>
      {shown && state.message && failed ? (
        <p role="alert" className="dash-err m-0 [overflow-wrap:anywhere]">
          {state.message}
        </p>
      ) : null}
      {copy ? (
        <div className="flex flex-col gap-1 text-[14px]">
          <a className="underline underline-offset-4 [overflow-wrap:anywhere]" href={copy.url} target="_blank" rel="noreferrer">
            Open the trial copy &ldquo;{copy.name}&rdquo; (opens in a new tab)
          </a>
          {copy.private ? (
            <p className="dash-muted m-0 text-[13px]">Open it on a computer and on a phone, then trash it yourself. It is in the private folder and not shared.</p>
          ) : (
            <p className="dash-err m-0">It may be shared: delete it now.</p>
          )}
        </div>
      ) : null}
      {shown && state.outcome ? <LookResultView outcome={state.outcome} /> : null}
    </div>
  );
}

/**
 * One sheet's row: Check (reads and plans, writes nothing), Try on a copy (restyles a private copy and, for a client's
 * sheet, runs the app's reads on it), and Restyle behind a confirm, open only after a clean Check on this row in this
 * view. The server checks again before it writes.
 */
export default function SheetLookRow({ row }: { row: Row }) {
  const [check, checkAction, checking] = useActionState(sheetLookAction, IDLE);
  const [trial, trialAction, copying] = useActionState(sheetLookAction, IDLE);
  const [restyle, restyleAction, restyling] = useActionState(sheetLookAction, IDLE);
  const [restyleOf, setRestyleOf] = useState<SheetLookFormState | null>(null);
  const [trialOf, setTrialOf] = useState<SheetLookFormState | null>(null);
  const [confirming, setConfirming] = useState(false);
  const restyleRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLParagraphElement>(null);
  const checkOutRef = useRef<HTMLDivElement>(null);
  const trialOutRef = useRef<HTMLDivElement>(null);
  const restyleOutRef = useRef<HTMLDivElement>(null);
  const confirmId = useId();
  const hintId = useId();
  const busy = checking || copying || restyling;
  const canRestyle = restyleOpen(check, restyleOf, trial, trialOf) && !busy;

  const press = (mode: SheetLookMode) => {
    setConfirming(false);
    if (mode === "check") startTransition(() => checkAction(lookForm(row.key, mode)));
    else if (mode === "copy") {
      setTrialOf(check);
      startTransition(() => trialAction(lookForm(row.key, mode)));
    }
    else {
      setRestyleOf(check);
      startTransition(() => restyleAction(lookForm(row.key, mode)));
    }
    // The pressed button is disabled while it runs, which drops focus, so it goes to where the answer will show.
    (mode === "check" ? checkOutRef : mode === "copy" ? trialOutRef : restyleOutRef).current?.focus();
  };
  const cancel = () => {
    setConfirming(false);
    restyleRef.current?.focus();
  };
  useOnChange(confirming, () => {
    if (confirming) confirmRef.current?.focus();
  });

  const nothingToDo = check.status === "done" && check.mode === "check" && check.outcome?.ok === true && check.outcome.plan?.requests === 0;
  const hint = busy
    ? null
    : nothingToDo
      ? "Nothing to restyle."
      : !checkedClean(check)
        ? "Restyle opens after a clean Check."
        : restyleOf === check
          ? "Check again before another Restyle."
          : copyFailedSince(check, trial, trialOf)
            ? "The trial copy did not pass, so Restyle is closed; fix what it found, then Check again."
            : null;

  if (!row.set) return <p className="dash-muted m-0 text-[13px]">Not set: its id is not in the server&apos;s Google settings.</p>;

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <button type="button" className="dash-btn dash-btn-ghost" disabled={busy} onClick={() => press("check")}>
          {checking ? "Checking…" : "Check"}
        </button>
        <button type="button" className="dash-btn dash-btn-ghost" disabled={busy} onClick={() => press("copy")}>
          {copying ? "Making the copy…" : "Try on a copy"}
        </button>
        <button
          ref={restyleRef}
          type="button"
          className="dash-btn dash-btn-primary"
          disabled={!canRestyle}
          aria-describedby={hint ? hintId : undefined}
          aria-expanded={confirming}
          aria-controls={confirming ? confirmId : undefined}
          onClick={() => setConfirming(true)}
        >
          {restyling ? "Restyling…" : "Restyle"}
        </button>
        {hint ? (
          <span id={hintId} className="dash-muted text-[13px]">
            {hint}
          </span>
        ) : null}
      </div>

      {confirming && canRestyle ? (
        <div
          id={confirmId}
          className="dash-panel flex flex-col gap-3 p-4"
          role="group"
          aria-label="Confirm Restyle"
          onKeyDown={(e) => {
            if (e.key === "Escape") cancel();
          }}
        >
          <p ref={confirmRef} tabIndex={-1} className="m-0 text-[14px] font-semibold outline-offset-4">
            Restyle changes {row.client ? "the client's own sheet" : `the ${row.label.toLowerCase()} itself`}.
          </p>
          <ul className="m-0 list-disc space-y-1 pl-5 text-[14px]">
            <li>Colours, fonts and borders change, the logo bar is added once its picture is live, and &ldquo;yellow&rdquo; lines say shaded. The Logbook is laid out for phones (narrower columns, two-line exercise rows). The cells and what they hold stay.</li>
            <li>The sheet&apos;s Version history in Google Sheets is the full restore.</li>
          </ul>
          <div className="flex flex-wrap gap-3">
            <button type="button" className="dash-btn dash-btn-danger" onClick={() => press("restyle")}>
              Restyle the sheet
            </button>
            <button type="button" className="dash-btn dash-btn-ghost" onClick={cancel}>
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      <Answer state={check} pending={checking} pendingText="Checking…" outcomeRef={checkOutRef} label={`Outcome of the Check of ${row.label}`} />
      <Answer state={trial} pending={copying} pendingText="Making and restyling the trial copy…" outcomeRef={trialOutRef} label={`Outcome of the trial copy of ${row.label}`} />
      <Answer state={restyle} pending={restyling} pendingText="Restyling the sheet…" outcomeRef={restyleOutRef} label={`Outcome of the Restyle of ${row.label}`} />
    </div>
  );
}
