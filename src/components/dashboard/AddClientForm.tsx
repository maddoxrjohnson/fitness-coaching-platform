"use client";

import { useActionState, useState } from "react";
import { addClientAction } from "@/app/app/checkin-actions";
import type { SettingsFormState } from "@/app/app/form-state";
import { FieldError, FormMessage, fieldProps, submitWithoutReset } from "./checkins/form-bits";

export default function AddClientForm({ zones, defaultZone, demo }: { zones: string[]; defaultZone: string; demo: boolean }) {
  const [state, formAction, pending] = useActionState(addClientAction, { status: "idle" } as SettingsFormState);
  // Controlled and submitted without a form reset (see submitWithoutReset), so what was typed stays after an error.
  const [name, setName] = useState("");
  const [zone, setZone] = useState(defaultZone);
  const [start, setStart] = useState("");

  return (
    <form onSubmit={submitWithoutReset(formAction)} className="flex flex-col gap-3">
      {demo ? <p className="dash-muted m-0 text-[13px]">The shared demo cannot add clients.</p> : null}
      <label className="flex w-[300px] max-w-full flex-col gap-1">
        <span className="dash-muted text-[13px]">Name</span>
        <input className="dash-input" name="displayName" autoComplete="off" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} {...fieldProps(state, "add", "displayName")} />
        <FieldError state={state} form="add" k="displayName" />
      </label>
      <label className="flex w-[300px] max-w-full flex-col gap-1">
        <span className="dash-muted text-[13px]">Client&apos;s time zone</span>
        <select className="dash-input" name="timezone" value={zone} onChange={(e) => setZone(e.target.value)} {...fieldProps(state, "add", "timezone")}>
          {zones.map((z) => (
            <option key={z} value={z}>
              {z.replaceAll("_", " ")}
            </option>
          ))}
        </select>
        <FieldError state={state} form="add" k="timezone" />
      </label>
      <label className="flex w-[300px] max-w-full flex-col gap-1">
        <span className="dash-muted text-[13px]">Start date (optional)</span>
        <input className="dash-input" type="date" name="startDate" value={start} onChange={(e) => setStart(e.target.value)} {...fieldProps(state, "add", "startDate")} />
        <span className="dash-muted text-[12px]">Empty: their first check-in.</span>
        <FieldError state={state} form="add" k="startDate" />
      </label>
      <div>
        <button type="submit" className="dash-btn dash-btn-primary" disabled={pending}>
          Add client
        </button>
      </div>
      <FormMessage state={state} />
    </form>
  );
}
