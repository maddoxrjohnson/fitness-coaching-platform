"use client";

import { useActionState } from "react";
import { type UpdateSheetFormState, updateSheetAction } from "@/app/app/sheet-actions";

/** Update sheet, as on the client page: writes the saved plan into the converted sheet. */
export default function UpdateSheetButton({ clientId }: { clientId: string }) {
  const [state, formAction, pending] = useActionState(updateSheetAction, { status: "idle" } as UpdateSheetFormState);
  return (
    <form action={formAction} className="flex flex-col gap-2">
      <input type="hidden" name="clientId" value={clientId} />
      <div>
        <button type="submit" className="dash-btn dash-btn-ghost" disabled={pending}>
          {pending ? "Updating sheet…" : "Update sheet from saved plan"}
        </button>
      </div>
      <div aria-live="polite" aria-atomic="true">
        {state.message && !pending ? <p className={state.status === "error" ? "dash-err m-0" : "dash-muted m-0 text-[13px]"}>{state.message}</p> : null}
      </div>
    </form>
  );
}
