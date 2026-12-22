"use client";

import { useActionState, useState } from "react";
import { saveAlertsAction, sendTestAlertAction } from "@/app/app/alert-actions";
import type { SettingsFormState } from "@/app/app/form-state";
import { FormMessage, submitWithoutReset } from "./checkins/form-bits";
import OneButtonForm from "./OneButtonForm";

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
  return <OneButtonForm action={sendTestAlertAction} label="Send a test alert" busy="Sending" />;
}
