"use client";

import { useActionState } from "react";
import type { SettingsFormState } from "@/app/app/checkin-actions";
import { signOutEverywhereAction } from "@/app/app/session-actions";
import { FormMessage } from "./checkins/form-bits";

/** "Sign out everywhere": ends every session, this one too, and goes to sign-in. */
export function SignOutEverywhereForm() {
  const [state, formAction, pending] = useActionState(signOutEverywhereAction, { status: "idle" } as SettingsFormState);
  return (
    <form action={formAction} className="flex flex-col gap-2">
      <div>
        <button type="submit" className="dash-btn dash-btn-ghost" disabled={pending}>
          {pending ? "Signing out" : "Sign out everywhere"}
        </button>
      </div>
      <FormMessage state={state} />
    </form>
  );
}
