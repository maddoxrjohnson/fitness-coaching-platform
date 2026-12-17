"use client";

import { useActionState } from "react";
import { type ExceptionFormState, moveCheckinAction, removeExceptionAction } from "@/app/app/actions";
import type { ExceptionRow } from "@/lib/checkins/exceptions";

const fmt = (d: string) =>
  new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(
    new Date(`${d}T00:00:00Z`),
  );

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
  const err = (k: string) =>
    state.errors?.[k] ? (
      <div className="dash-err" id={`err-move-${k}`}>
        {state.errors[k]}
      </div>
    ) : null;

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
                {fmt(e.originalDate)} moved to {fmt(e.newDate)}
                {e.deadlineHour !== null ? `, due by ${hourLabel(e.deadlineHour)}` : ""}
              </span>
              <form action={removeExceptionAction}>
                <input type="hidden" name="clientId" value={clientId} />
                <input type="hidden" name="exceptionId" value={e.id} />
                <button type="submit" className="dash-btn dash-btn-ghost" aria-label={`Remove move of ${fmt(e.originalDate)}`}>
                  Remove
                </button>
              </form>
            </li>
          ))}
        </ul>
      ) : null}
      <form action={formAction} className="flex flex-wrap items-end gap-3">
        <input type="hidden" name="clientId" value={clientId} />
        <label className="flex flex-col gap-1">
          <span className="dash-muted text-[13px]">Usual day</span>
          <input className="dash-input" type="date" name="originalDate" defaultValue={suggestedDate} required aria-invalid={state.errors?.originalDate ? true : undefined} aria-describedby={state.errors?.originalDate ? "err-move-originalDate" : undefined} />
          {err("originalDate")}
        </label>
        <label className="flex flex-col gap-1">
          <span className="dash-muted text-[13px]">Moved to</span>
          <input className="dash-input" type="date" name="newDate" required aria-invalid={state.errors?.newDate ? true : undefined} aria-describedby={state.errors?.newDate ? "err-move-newDate" : undefined} />
          {err("newDate")}
        </label>
        <label className="flex w-[130px] flex-col gap-1">
          <span className="dash-muted text-[13px]">Due by hour (optional)</span>
          <input className="dash-input" name="deadlineHour" inputMode="numeric" placeholder="12" aria-invalid={state.errors?.deadlineHour ? true : undefined} aria-describedby={state.errors?.deadlineHour ? "err-move-deadlineHour" : undefined} />
          {err("deadlineHour")}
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
