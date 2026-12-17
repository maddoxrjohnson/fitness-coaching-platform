"use client";

import { useActionState, useState } from "react";
import { type MaxClientsFormState, saveMaxClientsAction } from "@/app/app/actions";

/** The max clients, saved on its own beside the prices: a whole number, or empty for no limit. */
export default function MaxClientsForm({ current }: { current: number | null }) {
  const [state, formAction, pending] = useActionState(saveMaxClientsAction, { status: "idle" } as MaxClientsFormState);
  // Controlled, so a rejected save keeps what was typed (React resets uncontrolled fields after a form action).
  const [value, setValue] = useState(current === null ? "" : String(current));

  return (
    <form action={formAction} className="flex flex-col gap-4">
      <label className="flex w-[170px] flex-col gap-1">
        <span className="dash-muted text-[13px]">Max clients</span>
        <input
          className="dash-input"
          name="maxClients"
          inputMode="numeric"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          aria-invalid={state.error ? true : undefined}
          aria-describedby={state.error ? "err-max-clients" : undefined}
        />
        {state.error ? (
          <div className="dash-err" id="err-max-clients">
            {state.error}
          </div>
        ) : null}
      </label>
      <div>
        <button type="submit" className="dash-btn dash-btn-primary" disabled={pending}>
          Save max clients
        </button>
      </div>
      {state.status !== "idle" && !state.error ? (
        <p role="status" className="dash-muted m-0 text-[13px]">
          {state.message}
        </p>
      ) : null}
      {state.error ? (
        <p role="alert" className="dash-err m-0">
          {state.message}
        </p>
      ) : null}
    </form>
  );
}
