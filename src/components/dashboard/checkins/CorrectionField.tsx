"use client";

import { useActionState, useState } from "react";
import { saveCorrectionAction } from "@/app/app/checkin-actions";
import type { SettingsFormState } from "@/app/app/form-state";
import { FieldError, FormMessage, fieldProps, submitWithoutReset } from "./form-bits";

/** The coach's typed answer to one question. Saved empty, it removes the answer and the imported one shows again. */
export default function CorrectionField({ clientId, messageId, fieldKey, question, current }: { clientId: string; messageId: string; fieldKey: string; question: string; current: string }) {
  const [state, formAction, pending] = useActionState(saveCorrectionAction, { status: "idle" } as SettingsFormState);
  // Controlled and submitted without a form reset (see submitWithoutReset), so what was typed stays after a refused save.
  const [value, setValue] = useState(current);
  const form = `fix-${messageId}-${fieldKey}`;

  return (
    <form onSubmit={submitWithoutReset(formAction)} className="flex flex-col gap-1">
      <input type="hidden" name="clientId" value={clientId} />
      <input type="hidden" name="messageId" value={messageId} />
      <input type="hidden" name="key" value={fieldKey} />
      <div className="flex items-center gap-2">
        <div className="min-w-0 grow">
          <input
            className="dash-input"
            name="value"
            autoComplete="off"
            maxLength={2000}
            aria-label={`Your answer to: ${question}`}
            placeholder="Type your answer"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            {...fieldProps(state, form, "value")}
          />
        </div>
        <button type="submit" className="dash-btn dash-btn-ghost flex-none" disabled={pending}>
          Save
        </button>
      </div>
      <FieldError state={state} form={form} k="value" />
      {state.errors ? null : <FormMessage state={state} />}
    </form>
  );
}
