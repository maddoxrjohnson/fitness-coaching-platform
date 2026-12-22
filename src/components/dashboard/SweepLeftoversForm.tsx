"use client";

import { useActionState } from "react";
import { sweepLeftoversAction } from "@/app/app/pipeline-actions";
import type { SettingsFormState } from "@/app/app/form-state";
import { plural } from "@/lib/plural";
import { FormMessage } from "./checkins/form-bits";

/**
 * "Remove leftover files" on the notice after a delete that could not remove every file. The "could not be removed" line
 * goes once a sweep succeeds, so it never sits above the sweep's own result.
 */
export default function SweepLeftoversForm({ left }: { left: number }) {
  const [state, formAction, pending] = useActionState(sweepLeftoversAction, { status: "idle" } as SettingsFormState);
  return (
    <form action={formAction} className="flex flex-col gap-2">
      {state.status === "saved" ? null : (
        <p role="alert" className="dash-err m-0">
          {plural(left, "file")} on this computer could not be removed.
        </p>
      )}
      {state.status === "saved" ? null : (
        <div>
          <button type="submit" className="dash-btn dash-btn-ghost" disabled={pending}>
            {pending ? "Removing" : "Remove leftover files"}
          </button>
        </div>
      )}
      <FormMessage state={state} />
    </form>
  );
}
