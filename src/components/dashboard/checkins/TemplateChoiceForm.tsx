"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { saveTemplateChoiceAction } from "@/app/app/checkin-actions";
import type { SettingsFormState } from "@/app/app/form-state";
import type { TemplateSummary } from "@/lib/checkins/questionnaire-store";
import { FormMessage, submitWithoutReset } from "./form-bits";

export default function TemplateChoiceForm({
  clientId,
  templates,
  current,
}: {
  clientId: string;
  templates: TemplateSummary[];
  /** The assigned template's id, or null for none. */
  current: string | null;
}) {
  const [state, formAction, pending] = useActionState(saveTemplateChoiceAction, { status: "idle" } as SettingsFormState);
  const [picked, setPicked] = useState(current ?? "");

  return (
    <form onSubmit={submitWithoutReset(formAction)} className="flex flex-col gap-3">
      <h2 className="m-0 text-[14px] font-semibold">Questionnaire template</h2>
      <p className="dash-muted m-0 max-w-[60ch] text-[13px]">
        Changing it leaves past check-ins as they are.
      </p>
      {templates.length === 0 ? (
        <p className="dash-muted m-0 text-[13px]">
          There are no templates yet. <Link href="/app/templates/new">Make one</Link>.
        </p>
      ) : null}
      <input type="hidden" name="clientId" value={clientId} />
      <label className="flex w-[300px] max-w-full flex-col gap-1">
        <span className="dash-muted text-[13px]">Template</span>
        <select className="dash-input" name="templateId" value={picked} onChange={(e) => setPicked(e.target.value)}>
          <option value="">None</option>
          {templates.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name} (version {t.version}, {t.questionCount} question{t.questionCount === 1 ? "" : "s"})
            </option>
          ))}
        </select>
      </label>
      <div>
        <button type="submit" className="dash-btn dash-btn-primary" disabled={pending}>
          Save template
        </button>
      </div>
      <FormMessage state={state} />
    </form>
  );
}
