"use client";

import { useActionState } from "react";
import type { SettingsFormState } from "@/app/app/form-state";
import { saveStartDateAction } from "@/app/app/start-date-actions";
import { fmtDate } from "@/lib/billing/format";
import type { StartDate } from "@/lib/billing/start-date";
import { FieldError, FormMessage, fieldProps, submitWithoutReset } from "../checkins/form-bits";
import { useSavedValue } from "../use-saved-value";

const RENEWAL = {
  moved: "Stripe's next payment has moved to match.",
  waiting: "Stripe's next payment has not moved yet. It moves overnight.",
  // The daily job leaves a failed renewal alone until it is paid.
  failing: "Stripe's next payment has not moved yet. It moves the night after the failed payment is paid.",
};

/** The day coaching starts, which only the coach chooses: empty until he saves one, with no date suggested. */
export default function StartDateForm({ clientId, start, failing }: { clientId: string; start: StartDate; failing: boolean }) {
  const [state, formAction, pending] = useActionState(saveStartDateAction, { status: "idle" } as SettingsFormState);
  // Controlled and submitted without a form reset (see submitWithoutReset), so the typed date stays.
  const [date, setDate] = useSavedValue(start.startsOn ?? "", pending);

  return (
    <form onSubmit={submitWithoutReset(formAction)} className="flex flex-col gap-2">
      <input type="hidden" name="clientId" value={clientId} />
      <label className="flex w-[220px] max-w-full flex-col gap-1">
        <span className="dash-muted text-[13px]">Start date</span>
        <input className="dash-input" type="date" name="startsOn" value={date} onChange={(e) => setDate(e.target.value)} {...fieldProps(state, "start", "startsOn")} />
        <FieldError state={state} form="start" k="startsOn" />
      </label>
      <p className="dash-muted m-0 max-w-[60ch] text-[13px]">
        {start.startsOn ? "Paid time counts from this date." : `Until you enter a date, paid time counts from the day they paid, ${fmtDate(start.paidOn)}.`} Nothing is sent to the client.
      </p>
      {start.renewal ? <p className="dash-muted m-0 max-w-[60ch] text-[13px]">{RENEWAL[start.renewal === "waiting" && failing ? "failing" : start.renewal]}</p> : null}
      <div>
        <button type="submit" className="dash-btn dash-btn-primary" disabled={pending}>
          Save start date
        </button>
      </div>
      <FormMessage state={state} />
    </form>
  );
}
