"use client";

import { useActionState } from "react";
import type { SettingsFormState } from "@/app/app/checkin-actions";
import { disconnectGoogleAction, startGoogleConnectAction } from "@/app/app/google-actions";
import { FormMessage } from "./checkins/form-bits";

/** "Connect Google" or "Reconnect": the action sets the state cookie and goes on to Google's consent page. */
export function ConnectGoogleButton({ label }: { label: string }) {
  const [state, formAction, pending] = useActionState(startGoogleConnectAction, { status: "idle" } as SettingsFormState);
  return (
    <form action={formAction} className="flex flex-col gap-2">
      <div>
        <button type="submit" className="dash-btn dash-btn-primary" disabled={pending}>
          {pending ? "Opening Google" : label}
        </button>
      </div>
      <FormMessage state={state} />
    </form>
  );
}

/** "Disconnect Google", behind a second press, so a first connect with the wrong account can be undone. */
export function DisconnectGoogleForm() {
  const [state, formAction, pending] = useActionState(disconnectGoogleAction, { status: "idle" } as SettingsFormState);
  return (
    <details>
      <summary className="dash-muted cursor-pointer text-[13px] underline underline-offset-4">Disconnect Google</summary>
      <form action={formAction} className="mt-3 flex flex-col gap-3">
        <p className="dash-muted m-0 max-w-[60ch] text-[13px]">
          Sheets and the check-in inbox stop working until Google is connected again.
        </p>
        <div>
          <button type="submit" className="dash-btn dash-btn-danger" disabled={pending}>
            {pending ? "Disconnecting" : "Disconnect"}
          </button>
        </div>
        <FormMessage state={state} />
      </form>
    </details>
  );
}
