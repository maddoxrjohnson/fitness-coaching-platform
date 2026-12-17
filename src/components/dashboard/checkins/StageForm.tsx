"use client";

import { useActionState, useState } from "react";
import { setClientStageAction } from "@/app/app/actions";
import type { SettingsFormState } from "@/app/app/checkin-actions";
import { STAGE_LABELS, STAGES } from "@/lib/clients/stage-labels";
import { FormMessage, submitWithoutReset } from "./form-bits";

export default function StageForm({ clientId, current }: { clientId: string; current: string }) {
  const [state, formAction, pending] = useActionState(setClientStageAction, { status: "idle" } as SettingsFormState);
  const [stage, setStage] = useState(current);

  return (
    <form onSubmit={submitWithoutReset(formAction)} className="flex flex-col gap-3">
      <h2 className="m-0 text-[14px] font-semibold">Stage</h2>
      <p className="dash-muted m-0 max-w-[60ch] text-[13px]">
        Only active and lapsed clients get check-in tracking.
      </p>
      <input type="hidden" name="clientId" value={clientId} />
      <label className="flex w-[220px] max-w-full flex-col gap-1">
        <span className="dash-muted text-[13px]">Stage</span>
        <select className="dash-input" name="stage" value={stage} onChange={(e) => setStage(e.target.value)}>
          {(STAGES as readonly string[]).includes(current) ? null : <option value={current}>Pick a stage</option>}
          {STAGES.map((s) => (
            <option key={s} value={s}>
              {STAGE_LABELS[s]}
            </option>
          ))}
        </select>
      </label>
      <div>
        <button type="submit" className="dash-btn dash-btn-primary" disabled={pending}>
          Save stage
        </button>
      </div>
      <FormMessage state={state} />
    </form>
  );
}
