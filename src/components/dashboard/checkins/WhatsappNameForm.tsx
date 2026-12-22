"use client";

import { useActionState } from "react";
import { saveWhatsappNameAction } from "@/app/app/checkin-actions";
import type { SettingsFormState } from "@/app/app/form-state";
import { useSavedValue } from "../use-saved-value";
import { FieldError, FormMessage, fieldProps, submitWithoutReset } from "./form-bits";

/**
 * A name without what the server drops from it: the invisible marks a name copied from WhatsApp carries, and extra spaces
 * (cleanWhatsappName in src/lib/checkins/settings-forms.ts, whose module needs Node). Only compared, never sent.
 */
const visible = (name: string) => name.normalize("NFKC").replace(/\p{Cf}/gu, "").replace(/\s+/g, " ").trim();

/** `heading` false leaves out its own heading, where the page gives one (Bring in sheet's step). */
export default function WhatsappNameForm({ clientId, current, heading = true }: { clientId: string; current: string | null; heading?: boolean }) {
  const [state, formAction, pending] = useActionState(saveWhatsappNameAction, { status: "idle" } as SettingsFormState);
  // Controlled and submitted without a form reset (see submitWithoutReset), so what was typed or picked stays.
  const [name, setName] = useSavedValue(current ?? "", pending, visible);

  return (
    <form onSubmit={submitWithoutReset(formAction)} className="flex flex-col gap-3">
      {heading ? <h2 className="m-0 text-[14px] font-semibold">WhatsApp name</h2> : null}
      <p className="dash-muted m-0 max-w-[60ch] text-[13px]">
        Exactly as in their chat export (case and spaces ignored). Empty stops matching.
      </p>
      <input type="hidden" name="clientId" value={clientId} />
      <label className="flex w-[300px] max-w-full flex-col gap-1">
        <span className="dash-muted text-[13px]">Name in the chat export</span>
        <input className="dash-input" name="whatsappName" autoComplete="off" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} {...fieldProps(state, "wa", "whatsappName")} />
        <FieldError state={state} form="wa" k="whatsappName" />
      </label>
      <div>
        <button type="submit" className="dash-btn dash-btn-primary" disabled={pending}>
          Save name
        </button>
      </div>
      <FormMessage state={state} />
    </form>
  );
}
