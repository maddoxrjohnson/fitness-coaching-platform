"use client";

import { startTransition, useActionState, useEffect, useId, useRef, useState } from "react";
import type { BringInFormState, BringInMode } from "@/app/app/bring-in-actions";
import { IDLE, Outcome, checkedClean, stepForm, useFocusOnAnswer } from "./step-bits";

/**
 * A step's Check and Save. Save opens only after a clean Check on this page (the server checks again before it writes).
 * Once the step is done (`ready` false) the buttons go and the last outcome stays.
 */
export default function CheckSaveStep({
  clientId,
  action,
  ready,
  what,
  part,
}: {
  clientId: string;
  action: (prev: BringInFormState, data: FormData) => Promise<BringInFormState>;
  /** The step may run now: not locked and not done. */
  ready: boolean;
  /** The step's name for the outcome's label, as "the plan read". */
  what: string;
  part?: string;
}) {
  const [state, formAction, pending] = useActionState(action, IDLE);
  const [pressed, setPressed] = useState<BringInMode | null>(null);
  const checkRef = useRef<HTMLButtonElement>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  const outcomeRef = useRef<HTMLDivElement>(null);
  const clean = checkedClean(state);
  const hintId = useId();

  const run = (mode: BringInMode) => {
    setPressed(mode);
    startTransition(() => formAction(stepForm(clientId, mode, part ? { part } : {})));
    // The pressed button is disabled while the press runs; focus waits on the outcome, which says what is happening.
    outcomeRef.current?.focus();
  };
  useFocusOnAnswer(state, () => (clean ? saveRef.current : checkRef.current), outcomeRef);
  // The step done after a Save: its buttons go, so focus goes to the outcome rather than being dropped.
  const wasReady = useRef(ready);
  useEffect(() => {
    if (wasReady.current && !ready && document.activeElement === document.body) outcomeRef.current?.focus();
    wasReady.current = ready;
  }, [ready]);

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {ready ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <button ref={checkRef} type="button" className="dash-btn dash-btn-ghost" disabled={pending} onClick={() => run("check")}>
            {pending && pressed === "check" ? "Checking…" : "Check"}
          </button>
          <button
            ref={saveRef}
            type="button"
            className="dash-btn dash-btn-primary"
            disabled={pending || !clean}
            aria-describedby={!clean && !pending ? hintId : undefined}
            onClick={() => run("save")}
          >
            {pending && pressed === "save" ? "Saving…" : "Save"}
          </button>
          {!clean && !pending ? (
            <span id={hintId} className="dash-muted text-[13px]">
              Save opens after a clean Check.
            </span>
          ) : null}
        </div>
      ) : null}
      <Outcome state={state} pending={pending} pendingText={pressed === "save" ? "Saving…" : "Checking…"} outcomeRef={outcomeRef} label={`Outcome of ${what}`} />
    </div>
  );
}
