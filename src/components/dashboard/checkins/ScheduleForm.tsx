"use client";

import { useActionState, useState } from "react";
import { saveScheduleAction } from "@/app/app/checkin-actions";
import type { SettingsFormState } from "@/app/app/form-state";
import type { ScheduleRule, WeekBoundary } from "@/lib/checkins/schedule";
import { WEEKDAY_NAMES, WEEK_ORDER, formatPhotoGap, hourLabel } from "@/lib/checkins/schedule-labels";
import { FieldError, FormMessage, fieldProps, submitWithoutReset } from "./form-bits";

const HOURS = Array.from({ length: 24 }, (_, h) => h);
const BOUNDARIES: [WeekBoundary, string][] = [
  ["starts", "Check-in day starts the new week"],
  ["ends", "Check-in day ends the week; the next day opens a new week"],
];

export default function ScheduleForm({
  clientId,
  initial,
  today,
  zoneName,
}: {
  clientId: string;
  /** The rule to start from (the one in force today, or the defaults). */
  initial: Omit<ScheduleRule, "effectiveFrom">;
  /** Today in the client's time zone, YYYY-MM-DD. */
  today: string;
  /** The client's time zone, as a name to show. */
  zoneName: string;
}) {
  const [state, formAction, pending] = useActionState(saveScheduleAction, { status: "idle" } as SettingsFormState);
  // Controlled and submitted without a form reset (see submitWithoutReset), so what was typed or picked stays.
  const [days, setDays] = useState<number[]>([...initial.days]);
  const [main, setMain] = useState(String(initial.mainWeekday));
  const [perDay, setPerDay] = useState(String(initial.perDay));
  const [gap, setGap] = useState(formatPhotoGap(initial.photoGapMinutes));
  const [deadline, setDeadline] = useState(String(initial.deadlineHour));
  const [from, setFrom] = useState(today);
  const [boundary, setBoundary] = useState<WeekBoundary>(initial.weekBoundary ?? "starts");

  const toggle = (d: number, on: boolean) => {
    const next = on ? [...days, d] : days.filter((x) => x !== d);
    setDays(next);
    // The main day must be a check-in day: follow the first chosen day when the old one is unticked.
    const first = WEEK_ORDER.find((x) => next.includes(x));
    if (!next.includes(Number(main)) && first !== undefined) setMain(String(first));
  };
  const chosen = WEEK_ORDER.filter((d) => days.includes(d));

  return (
    <form onSubmit={submitWithoutReset(formAction)} className="flex flex-col gap-4">
      <input type="hidden" name="clientId" value={clientId} />
      <fieldset className="m-0 flex flex-col gap-1 border-0 p-0" {...fieldProps(state, "sched", "days")}>
        <legend className="dash-muted mb-1 p-0 text-[13px]">Check-in days</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-2">
          {WEEK_ORDER.map((d) => (
            <label key={d} className="flex items-center gap-2 text-[14px]">
              <input type="checkbox" name="days" value={d} checked={days.includes(d)} onChange={(e) => toggle(d, e.target.checked)} />
              {WEEKDAY_NAMES[d].slice(0, 3)}
            </label>
          ))}
        </div>
        <FieldError state={state} form="sched" k="days" />
      </fieldset>

      <fieldset className="m-0 flex flex-col gap-1 border-0 p-0" {...fieldProps(state, "sched", "weekBoundary")}>
        <legend className="dash-muted mb-1 p-0 text-[13px]">Weeks</legend>
        {BOUNDARIES.map(([value, words]) => (
          <label key={value} className="flex items-center gap-2 text-[14px]">
            <input type="radio" name="weekBoundary" value={value} checked={boundary === value} onChange={() => setBoundary(value)} />
            {words}
          </label>
        ))}
        <FieldError state={state} form="sched" k="weekBoundary" />
      </fieldset>

      <div className="flex flex-wrap items-start gap-4">
        <label className="flex w-[200px] flex-col gap-1">
          <span className="dash-muted text-[13px]">Main weekly day</span>
          <select className="dash-input" name="mainWeekday" value={main} onChange={(e) => setMain(e.target.value)} {...fieldProps(state, "sched", "mainWeekday")}>
            {chosen.length === 0 ? <option value="">Pick check-in days first</option> : null}
            {chosen.map((d) => (
              <option key={d} value={d}>
                {WEEKDAY_NAMES[d]}
              </option>
            ))}
          </select>
          <FieldError state={state} form="sched" k="mainWeekday" />
        </label>
        <label className="flex w-[150px] flex-col gap-1">
          <span className="dash-muted text-[13px]">Check-ins per day</span>
          <input className="dash-input" name="perDay" inputMode="numeric" value={perDay} onChange={(e) => setPerDay(e.target.value)} {...fieldProps(state, "sched", "perDay")} />
          <FieldError state={state} form="sched" k="perDay" />
        </label>
        <label className="flex w-[170px] flex-col gap-1">
          <span className="dash-muted text-[13px]">Photo gap</span>
          <input className="dash-input" name="photoGap" value={gap} onChange={(e) => setGap(e.target.value)} {...fieldProps(state, "sched", "photoGapMinutes")} />
          <span className="dash-muted text-[12px]">Photos further apart start a new check-in (90m, 2h 30m).</span>
          <FieldError state={state} form="sched" k="photoGapMinutes" />
        </label>
      </div>

      <div className="flex flex-wrap items-start gap-4">
        <label className="flex w-[200px] flex-col gap-1">
          <span className="dash-muted text-[13px]">Due by ({zoneName})</span>
          <select className="dash-input" name="deadlineHour" value={deadline} onChange={(e) => setDeadline(e.target.value)} {...fieldProps(state, "sched", "deadlineHour")}>
            {HOURS.map((h) => (
              <option key={h} value={h}>
                {hourLabel(h)}
              </option>
            ))}
          </select>
          <FieldError state={state} form="sched" k="deadlineHour" />
        </label>
        <label className="flex w-[200px] flex-col gap-1">
          <span className="dash-muted text-[13px]">In force from</span>
          <input className="dash-input" type="date" name="effectiveFrom" value={from} onChange={(e) => setFrom(e.target.value)} {...fieldProps(state, "sched", "effectiveFrom")} />
          <span className="dash-muted text-[12px]">Check-ins before this day keep the schedule they were sent under.</span>
          <FieldError state={state} form="sched" k="effectiveFrom" />
        </label>
      </div>

      <div>
        <button type="submit" className="dash-btn dash-btn-primary" disabled={pending}>
          Save schedule
        </button>
      </div>
      <FormMessage state={state} />
    </form>
  );
}
