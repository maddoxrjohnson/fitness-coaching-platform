"use client";

import { useActionState, useState } from "react";
import { saveAlertsAction, sendTestAlertAction } from "@/app/app/alert-actions";
import type { SettingsFormState } from "@/app/app/checkin-actions";
import { FormMessage, submitWithoutReset } from "./checkins/form-bits";

/** Alerts on or off. Controlled and submitted without a form reset (see submitWithoutReset), so the tick stays. */
export function AlertsSwitchForm({ enabled }: { enabled: boolean }) {
  const [state, formAction, pending] = useActionState(saveAlertsAction, { status: "idle" } as SettingsFormState);
  const [on, setOn] = useState(enabled);
  return (
    <form onSubmit={submitWithoutReset(formAction)} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-[14px]">
          <input type="checkbox" name="enabled" checked={on} onChange={(e) => setOn(e.target.checked)} />
          Email me alerts
        </label>
        <button type="submit" className="dash-btn dash-btn-primary" disabled={pending}>
          Save
        </button>
      </div>
      <FormMessage state={state} />
    </form>
  );
}

/** "Send a test alert": one fixed email from the connected account to itself. */
export function SendTestAlertForm() {
  const [state, formAction, pending] = useActionState(sendTestAlertAction, { status: "idle" } as SettingsFormState);
  return (
    <form action={formAction} className="flex flex-col gap-2">
      <div>
        <button type="submit" className="dash-btn dash-btn-ghost" disabled={pending}>
          {pending ? "Sending" : "Send a test alert"}
        </button>
      </div>
      <FormMessage state={state} />
    </form>
  );
}
