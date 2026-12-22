"use client";

import { useActionState, useRef } from "react";
import { type ExceptionFormState, moveCheckinAction, removeExceptionAction } from "@/app/app/actions";
import type { ExceptionRow } from "@/lib/checkins/exceptions";
import { dayLabel } from "@/lib/checkins/schedule-labels";
import { FieldError, fieldProps, submitWithoutReset } from "./checkins/form-bits";
import { useOnChange } from "./use-on-change";

const hourLabel = (h: number) => `${h % 12 === 0 ? 12 : h % 12}${h < 12 ? " AM" : " PM"}`;

export default function MoveCheckin({
  clientId,
  exceptions,
  suggestedDate,
}: {
  clientId: string;
  exceptions: ExceptionRow[];
  /** The client's next check-in day, to prefill the form. */
  suggestedDate: string;
}) {
  const [state, formAction, pending] = useActionState(moveCheckinAction, { status: "idle" } as ExceptionFormState);
  const formRef = useRef<HTMLFormElement>(null);
  // Ready for the next move once one is saved. A refused one keeps what was typed (see submitWithoutReset).
  useOnChange(state, () => {
    if (state.status === "saved") formRef.current?.reset();
  });

  return (
    <div>
      <h2 className="m-0 mb-1 text-[14px] font-semibold">Moved check-in days</h2>
      <p className="dash-muted m-0 mb-3 text-[13px]">
        Log a moved check-in day so it isn&apos;t marked off schedule.
      </p>
      {exceptions.length > 0 ? (
        <ul className="m-0 mb-3 flex list-none flex-col gap-1.5 p-0">
          {exceptions.map((e) => (
            <li key={e.id} className="flex flex-wrap items-center gap-3 text-[14px]">
              <span>
                {dayLabel(e.originalDate)} moved to {dayLabel(e.newDate)}
                {e.deadlineHour !== null ? `, due by ${hourLabel(e.deadlineHour)}` : ""}
              </span>
              <form action={removeExceptionAction}>
                <input type="hidden" name="clientId" value={clientId} />
                <input type="hidden" name="exceptionId" value={e.id} />
                <button type="submit" className="dash-btn dash-btn-ghost" aria-label={`Remove move of ${dayLabel(e.originalDate)}`}>
                  Remove
                </button>
              </form>
            </li>
          ))}
        </ul>
      ) : null}
      <form ref={formRef} action={formAction} onSubmit={submitWithoutReset(formAction)} className="flex flex-wrap items-end gap-3">
        <input type="hidden" name="clientId" value={clientId} />
        <label className="flex flex-col gap-1">
          <span className="dash-muted text-[13px]">Usual day</span>
          <input className="dash-input" type="date" name="originalDate" defaultValue={suggestedDate} required {...fieldProps(state, "move", "originalDate")} />
          <FieldError state={state} form="move" k="originalDate" />
        </label>
        <label className="flex flex-col gap-1">
          <span className="dash-muted text-[13px]">Moved to</span>
          <input className="dash-input" type="date" name="newDate" required {...fieldProps(state, "move", "newDate")} />
          <FieldError state={state} form="move" k="newDate" />
        </label>
        <label className="flex w-[130px] flex-col gap-1">
          <span className="dash-muted text-[13px]">Due by hour (optional)</span>
          <input className="dash-input" name="deadlineHour" inputMode="numeric" placeholder="12" {...fieldProps(state, "move", "deadlineHour")} />
          <FieldError state={state} form="move" k="deadlineHour" />
        </label>
        <button type="submit" className="dash-btn dash-btn-primary" disabled={pending}>
          Move check-in
        </button>
      </form>
      {state.status !== "idle" && !state.errors ? (
        <p role="status" className="dash-muted m-0 mt-2 text-[13px]">
          {state.message}
        </p>
      ) : null}
      {state.errors ? (
        <p role="alert" className="dash-err m-0 mt-2">
          {state.message}
        </p>
      ) : null}
    </div>
  );
}
