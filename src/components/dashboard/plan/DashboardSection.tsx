"use client";

import Link from "next/link";
import { KEY_DATE_FIELDS, MAX_KEY_DATES } from "@/lib/plan/types";
import { ManagedSwitch, type PlanEditor, PlanInput } from "./fields";
import RowButtons from "./RowButtons";

const KEY_DATES = "dashboard.keyDates";

/** The detail boxes in the sheet's order, with the keyboard each text box asks for; dates use the browser's date picker. */
const DETAILS: [string, string, "date" | "decimal" | "numeric" | "text"][] = [
  ["dob", "Date of birth", "date"],
  ["heightFt", "Height (ft)", "numeric"],
  ["heightIn", "Height (in)", "decimal"],
  ["prevStageWeight", "Previous stage weight (lbs)", "decimal"],
  ["endDate", "End date", "date"],
  ["division", "Division", "text"],
];

/**
 * The plan editor's Dashboard details: the client details, key dates and (through the targets cards) free meals on the
 * client sheet's Dashboard tab. The plan form keeps the state and submits it; this only reads and sets the form's
 * values by path (`dashboard.keyDates.0.event`). Name, email and phone are the client record's, shown here read-only.
 */
export default function DashboardSection({
  contact,
  clientId,
  dobFromIntake = false,
  ...editor
}: PlanEditor & {
  /** The client record's name, email and phone; null when not set. */
  contact: { name: string; email: string | null; phone: string | null };
  clientId: string;
  /** The date of birth shown is the intake's, filled in because the plan had none; a note says so until it changes. */
  dobFromIntake?: boolean;
}) {
  const dobNote = dobFromIntake ? "dashboard-dob-note" : undefined;

  return (
    <div className="flex flex-col gap-4">
      <ManagedSwitch
        {...editor}
        path="dashboard.managed"
        label="Write these details to the client's sheet"
        noteId="dashboard-managed-note"
        on="On: Update sheet writes these to the Dashboard tab."
        off="Off: the sheet's Dashboard tab is left alone. Saved here, not written."
      />

      <dl className="m-0 grid max-w-[720px] grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-4">
        {(
          [
            ["Name", contact.name],
            ["Email", contact.email],
            ["Phone", contact.phone],
          ] as const
        ).map(([label, value]) => (
          <div key={label} className="flex flex-col gap-1">
            <dt className="dash-muted text-[13px]">{label}</dt>
            <dd className={`m-0 ${value ? "" : "dash-muted"}`}>{value || "not set"}</dd>
          </div>
        ))}
      </dl>
      <p className="dash-muted m-0 max-w-[720px] text-[13px]">
        <Link href={`/app/clients/${clientId}/checkins/settings#contact`} className="underline underline-offset-4">
          Edit in Check-in settings
        </Link>
      </p>

      <div className="grid max-w-[720px] grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-4">
        {DETAILS.map(([key, label, kind]) => (
          <label key={key} className="flex flex-col gap-1">
            <span className="dash-muted text-[13px]">{label}</span>
            <PlanInput {...editor} path={`dashboard.${key}`} label={label} kind={kind} note={key === "dob" ? dobNote : undefined} />
            {key === "dob" && dobNote ? (
              <span id={dobNote} className="dash-muted text-[13px]">
                From the intake form. Save the plan to keep it.
              </span>
            ) : null}
          </label>
        ))}
      </div>

      <div className="overflow-x-auto">
        <table className="dash-table min-w-[560px] max-w-[720px]">
          <thead>
            <tr>
              <th scope="col">#</th>
              <th scope="col">Date</th>
              <th scope="col">Event</th>
              <th scope="col">Row</th>
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: MAX_KEY_DATES }, (_, i) => (
              <tr key={i}>
                <th scope="row" className="dash-muted w-[28px]">
                  {i + 1}
                </th>
                <td className="w-[170px]">
                  <PlanInput {...editor} path={`${KEY_DATES}.${i}.date`} label={`Key date ${i + 1} date`} kind="date" />
                </td>
                <td className="min-w-[200px]">
                  <PlanInput {...editor} path={`${KEY_DATES}.${i}.event`} label={`Key date ${i + 1} event`} kind="text" />
                </td>
                <td className="whitespace-nowrap">
                  <RowButtons {...editor} list={KEY_DATES} fields={KEY_DATE_FIELDS} row={i} count={MAX_KEY_DATES} name="key date" idPrefix="key-date" />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="dash-muted m-0 max-w-[720px] text-[13px]">
        Free meals are set in each day type&apos;s macro targets.
      </p>
    </div>
  );
}
