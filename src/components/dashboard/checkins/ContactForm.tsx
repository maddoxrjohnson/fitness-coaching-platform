"use client";

import { useActionState, useState } from "react";
import { saveContactAction } from "@/app/app/checkin-actions";
import type { SettingsFormState } from "@/app/app/form-state";
import { FieldError, FormMessage, fieldProps, submitWithoutReset } from "./form-bits";

type Contact = { name: string; email: string | null; phone: string | null };

const FIELDS = [
  ["displayName", "Name", "text"],
  ["email", "Email", "email"],
  ["phone", "Phone", "tel"],
] as const;

export default function ContactForm({ clientId, current }: { clientId: string; current: Contact }) {
  const [state, formAction, pending] = useActionState(saveContactAction, { status: "idle" } as SettingsFormState);
  // Controlled and submitted without a form reset (see submitWithoutReset), so what was typed stays. noValidate lets the
  // server's messages show instead of the browser's own email check.
  const [values, setValues] = useState<Record<string, string>>({
    displayName: current.name,
    email: current.email ?? "",
    phone: current.phone ?? "",
  });

  return (
    <form id="contact" noValidate onSubmit={submitWithoutReset(formAction)} className="flex flex-col gap-3">
      <h2 className="m-0 text-[14px] font-semibold">Contact details</h2>
      <p className="dash-muted m-0 max-w-[60ch] text-[13px]">
        Update sheet writes these when Dashboard details are on.
      </p>
      <input type="hidden" name="clientId" value={clientId} />
      <div className="grid max-w-[720px] grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-4">
        {FIELDS.map(([key, label, type]) => (
          <label key={key} className="flex flex-col gap-1">
            <span className="dash-muted text-[13px]">{label}</span>
            <input
              className="dash-input"
              type={type}
              name={key}
              autoComplete="off"
              value={values[key]}
              onChange={(e) => setValues((v) => ({ ...v, [key]: e.target.value }))}
              {...fieldProps(state, "contact", key)}
            />
            <FieldError state={state} form="contact" k={key} />
          </label>
        ))}
      </div>
      <div>
        <button type="submit" className="dash-btn dash-btn-primary" disabled={pending}>
          Save contact details
        </button>
      </div>
      <FormMessage state={state} />
    </form>
  );
}
