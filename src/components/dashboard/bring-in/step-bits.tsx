"use client";

import type { RefObject } from "react";
import type { BringInFormState, BringInMode } from "@/app/app/bring-in-actions";
import { useOnChange } from "../use-on-change";
import StepResultView from "./StepResultView";

export const IDLE: BringInFormState = { status: "idle" };

/** The form a step's button sends: the client, what was pressed and any extra field (the part). */
export function stepForm(clientId: string, mode: BringInMode, extra: Record<string, string> = {}): FormData {
  const data = new FormData();
  data.set("clientId", clientId);
  data.set("mode", mode);
  for (const [k, v] of Object.entries(extra)) data.set(k, v);
  return data;
}

/** A Check that found nothing to stop the write it allows. */
export const checkedClean = (state: BringInFormState) => state.status === "done" && state.mode === "check" && state.result?.ok === true;

/**
 * Moves focus once each press has its answer: the buttons are disabled while it runs, which drops focus, so it goes to
 * what comes next (`pick`: the Save after a clean Check, say), or to the outcome when there is no button left.
 */
export function useFocusOnAnswer(state: BringInFormState, pick: () => HTMLElement | null, outcome: RefObject<HTMLElement | null>) {
  useOnChange(state, () => {
    if (state.status === "idle") return;
    const target = pick();
    (target && !(target as HTMLButtonElement).disabled ? target : outcome.current)?.focus();
  });
}

/** Once the step is done (`ready` goes false) its buttons go, so focus goes to the outcome rather than being dropped. */
export function useFocusWhenDone(ready: boolean, outcome: RefObject<HTMLElement | null>) {
  useOnChange(ready, () => {
    if (!ready && document.activeElement === document.body) outcome.current?.focus();
  });
}

/**
 * A press's outcome: while it runs, what it is doing (`pendingText`), then its sentence, in a live region present from
 * the start, so screen readers announce each; then the step's report. `outcomeRef` takes focus when a press starts (its
 * button is disabled while it runs) and when no button is left to focus after it.
 */
export function Outcome({
  state,
  pending,
  pendingText,
  outcomeRef,
  label,
}: {
  state: BringInFormState;
  pending: boolean;
  pendingText: string;
  outcomeRef: RefObject<HTMLDivElement | null>;
  label: string;
}) {
  const shown = !pending && state.status !== "idle";
  const failed = state.status === "error" || state.result?.ok === false;
  return (
    <div ref={outcomeRef} tabIndex={-1} role="group" aria-label={label} className="flex min-w-0 flex-col gap-3 outline-offset-4">
      <div aria-live="polite" aria-atomic="true">
        {pending ? <p className="dash-muted m-0 text-[14px]">{pendingText}</p> : null}
        {shown && state.message ? <p className={failed ? "dash-err m-0" : "m-0 text-[14px] font-semibold"}>{state.message}</p> : null}
      </div>
      {shown && state.result ? <StepResultView result={state.result} /> : null}
    </div>
  );
}
