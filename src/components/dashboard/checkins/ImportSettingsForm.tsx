"use client";

import { useActionState, useState } from "react";
import { saveImportSettingsAction } from "@/app/app/checkin-actions";
import type { SettingsFormState } from "@/app/app/form-state";
import type { ImportSettings } from "@/lib/checkins/import-settings";
import { FieldError, FormMessage, fieldProps, submitWithoutReset } from "./form-bits";

export default function ImportSettingsForm({ current, zones }: { current: ImportSettings | null; zones: string[] }) {
  const [state, formAction, pending] = useActionState(saveImportSettingsAction, { status: "idle" } as SettingsFormState);
  // Controlled and submitted without a form reset (see submitWithoutReset), so what was typed or picked stays.
  const [zone, setZone] = useState(current?.phoneTimeZone ?? "");
  const [dateOrder, setDateOrder] = useState<string>(current?.dateOrder ?? "");
  const [names, setNames] = useState((current?.coachNames ?? []).join("\n"));
  // A saved zone the runtime no longer lists still shows as picked.
  const options = zone !== "" && !zones.includes(zone) ? [zone, ...zones] : zones;

  return (
    <form onSubmit={submitWithoutReset(formAction)} className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start gap-4">
        <label className="flex w-[260px] flex-col gap-1">
          <span className="dash-muted text-[13px]">Phone time zone</span>
          <select className="dash-input" name="phoneTimeZone" value={zone} onChange={(e) => setZone(e.target.value)} {...fieldProps(state, "imp", "phoneTimeZone")}>
            <option value="">Pick a time zone</option>
            {options.map((z) => (
              <option key={z} value={z}>
                {z.replaceAll("_", " ")}
              </option>
            ))}
          </select>
          <span className="dash-muted text-[12px]">Your iPhone&apos;s zone when you export.</span>
          <FieldError state={state} form="imp" k="phoneTimeZone" />
        </label>
        <fieldset className="m-0 flex flex-col gap-1 border-0 p-0" {...fieldProps(state, "imp", "dateOrder")}>
          <legend className="dash-muted mb-1 p-0 text-[13px]">Dates in the export</legend>
          <label className="flex items-center gap-2 text-[14px]">
            <input type="radio" name="dateOrder" value="MDY" checked={dateOrder === "MDY"} onChange={() => setDateOrder("MDY")} />
            Month first (11/3/26)
          </label>
          <label className="flex items-center gap-2 text-[14px]">
            <input type="radio" name="dateOrder" value="DMY" checked={dateOrder === "DMY"} onChange={() => setDateOrder("DMY")} />
            Day first (3/11/26)
          </label>
          <FieldError state={state} form="imp" k="dateOrder" />
        </fieldset>
      </div>
      <label className="flex w-[300px] max-w-full flex-col gap-1">
        <span className="dash-muted text-[13px]">Your WhatsApp names, one per line</span>
        <textarea className="dash-input" name="coachNames" rows={3} value={names} onChange={(e) => setNames(e.target.value)} {...fieldProps(state, "imp", "coachNames")} />
        <span className="dash-muted text-[12px]">Your own name in exports.</span>
        <FieldError state={state} form="imp" k="coachNames" />
      </label>
      <div>
        <button type="submit" className="dash-btn dash-btn-primary" disabled={pending}>
          Save import settings
        </button>
      </div>
      <FormMessage state={state} />
    </form>
  );
}
