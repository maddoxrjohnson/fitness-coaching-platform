"use client";

import { useActionState } from "react";
import type { SettingsFormState } from "@/app/app/form-state";
import { FormMessage } from "./checkins/form-bits";

/** One button that runs `action`, with its outcome underneath. `busy` is the button's word while it runs. */
export default function OneButtonForm({
  action,
  label,
  busy,
  primary = false,
}: {
  action: (prev: SettingsFormState) => Promise<SettingsFormState>;
  label: string;
  busy: string;
  primary?: boolean;
}) {
  const [state, formAction, pending] = useActionState(action, { status: "idle" } as SettingsFormState);
  return (
    <form action={formAction} className="flex flex-col gap-2">
      <div>
        <button type="submit" className={`dash-btn ${primary ? "dash-btn-primary" : "dash-btn-ghost"}`} disabled={pending}>
          {pending ? busy : label}
        </button>
      </div>
      <FormMessage state={state} />
    </form>
  );
}
