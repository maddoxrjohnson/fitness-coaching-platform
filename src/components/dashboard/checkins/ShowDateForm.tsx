"use client";

import { useActionState } from "react";
import { saveShowDateAction } from "@/app/app/checkin-actions";
import type { SettingsFormState } from "@/app/app/form-state";
import { useSavedValue } from "../use-saved-value";
import { FieldError, FormMessage, fieldProps, submitWithoutReset } from "./form-bits";

export default function ShowDateForm({ clientId, current }: { clientId: string; current: string | null }) {
  const [state, formAction, pending] = useActionState(saveShowDateAction, { status: "idle" } as SettingsFormState);
  // Controlled and submitted without a form reset (see submitWithoutReset), so the picked date stays.
  const [date, setDate] = useSavedValue(current ?? "", pending);

  return (
    <form onSubmit={submitWithoutReset(formAction)} className="flex flex-col gap-3">
      <h2 className="m-0 text-[14px] font-semibold">Show date</h2>
      <p className="dash-muted m-0 max-w-[60ch] text-[13px]">Empty for none.</p>
      <input type="hidden" name="clientId" value={clientId} />
      <label className="flex w-[220px] max-w-full flex-col gap-1">
        <span className="dash-muted text-[13px]">Date</span>
        <input className="dash-input" type="date" name="showDate" value={date} onChange={(e) => setDate(e.target.value)} {...fieldProps(state, "show", "showDate")} />
        <FieldError state={state} form="show" k="showDate" />
      </label>
      <div>
        <button type="submit" className="dash-btn dash-btn-primary" disabled={pending}>
          Save show date
        </button>
      </div>
      <FormMessage state={state} />
    </form>
  );
}
