"use client";

import { useActionState } from "react";
import type { SettingsFormState } from "@/app/app/checkin-actions";
import { checkInboxNowAction } from "@/app/app/inbox-actions";
import { FormMessage } from "./checkins/form-bits";

/** "Check inbox now" (the server's copy only): one pass of the inbox and the trackers, then a short count. */
export default function CheckInboxNowForm() {
  const [state, formAction, pending] = useActionState(checkInboxNowAction, { status: "idle" } as SettingsFormState);
  return (
    <form action={formAction} className="flex flex-col gap-2">
      <div>
        <button type="submit" className="dash-btn dash-btn-primary" disabled={pending}>
          {pending ? "Checking" : "Check inbox now"}
        </button>
      </div>
      <FormMessage state={state} />
    </form>
  );
}
