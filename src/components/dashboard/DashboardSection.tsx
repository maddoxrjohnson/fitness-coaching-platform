"use client";

import Link from "next/link";
import { keyDateClearPairs, keyDateSwapPairs } from "@/lib/plan/dashboard";
import { MAX_KEY_DATES } from "@/lib/plan/types";

const MANAGED = "dashboard.managed";
const moveButtonId = (i: number, up: boolean) => `key-date-move-${up ? "up" : "down"}-${i}`;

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
  get,
  set,
  edited,
  errors,
  contact,
  clientId,
  dobFromIntake = false,
}: {
  get: (path: string) => string;
  set: (...pairs: [string, string][]) => void;
  /** Whether a field differs from the saved plan, to mark it as the form's own fields are. */
  edited: (path: string) => true | undefined;
  errors: Record<string, string>;
  /** The client record's name, email and phone; null when not set. */
  contact: { name: string; email: string | null; phone: string | null };
  clientId: string;
  /** The date of birth shown is the intake's, filled in because the plan had none; a note says so until it changes. */
  dobFromIntake?: boolean;
}) {
  const managed = get(MANAGED) === "true";
  const row = (i: number) => `dashboard.keyDates.${i}`;
  const isEmpty = (i: number) => get(`${row(i)}.date`).trim() === "" && get(`${row(i)}.event`).trim() === "";

  const swap = (i: number, j: number) => {
    set(...keyDateSwapPairs(get, i, j));
    // Keep the focus on the key date that moved, so pressing again moves it another row instead of back. At either
    // end the same button is disabled, so the focus goes to the row's other one.
    const up = j < i;
    const same = (up && j > 0) || (!up && j < MAX_KEY_DATES - 1);
    const id = moveButtonId(j, same ? up : !up);
    requestAnimationFrame(() => document.getElementById(id)?.focus());
  };

  const clear = (i: number) => {
    set(...keyDateClearPairs(i));
    // Clear disables itself once the row is empty, which would drop the focus to the page; keep it on the row instead.
    requestAnimationFrame(() => document.querySelector<HTMLInputElement>(`input[name="${row(i)}.date"]`)?.focus());
  };

  const err = (path: string) =>
    errors[path] ? (
      <div id={`err-${path}`} className="dash-err">
        {errors[path]}
      </div>
    ) : null;
  const describedBy = (path: string, note?: string) => [note, errors[path] ? `err-${path}` : undefined].filter(Boolean).join(" ") || undefined;

  const input = (path: string, label: string, kind: "date" | "decimal" | "numeric" | "text", note?: string) => (
    <>
      <input
        className="dash-input"
        name={path}
        type={kind === "date" ? "date" : undefined}
        inputMode={kind === "date" ? undefined : kind}
        data-changed={edited(path)}
        value={get(path)}
        onChange={(e) => set([path, e.target.value])}
        aria-label={label}
        aria-invalid={errors[path] ? true : undefined}
        aria-describedby={describedBy(path, note)}
      />
      {err(path)}
    </>
  );
  const dobNote = dobFromIntake ? "dashboard-dob-note" : undefined;

  return (
    <div className="flex flex-col gap-4">

      <div className="flex max-w-[720px] flex-col gap-1">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={managed}
            onChange={(e) => set([MANAGED, e.target.checked ? "true" : "false"])}
            aria-invalid={errors[MANAGED] ? true : undefined}
            aria-describedby={describedBy(MANAGED, "dashboard-managed-note")}
          />
          Write these details to the client&apos;s sheet
        </label>
        <p id="dashboard-managed-note" className="dash-muted m-0 text-[13px]">
          {managed
            ? "On: Update sheet writes these to the Dashboard tab."
            : "Off: the sheet's Dashboard tab is left alone. Saved here, not written."}
        </p>
        {err(MANAGED)}
      </div>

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
            {input(`dashboard.${key}`, label, kind, key === "dob" ? dobNote : undefined)}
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
                <td className="w-[170px]">{input(`${row(i)}.date`, `Key date ${i + 1} date`, "date")}</td>
                <td className="min-w-[200px]">{input(`${row(i)}.event`, `Key date ${i + 1} event`, "text")}</td>
                <td className="whitespace-nowrap">
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      className="dash-btn dash-btn-ghost !h-[36px] !px-3"
                      id={moveButtonId(i, true)}
                      disabled={i === 0}
                      onClick={() => swap(i, i - 1)}
                      aria-label={`Move key date ${i + 1} up`}
                    >
                      Up
                    </button>
                    <button
                      type="button"
                      className="dash-btn dash-btn-ghost !h-[36px] !px-3"
                      id={moveButtonId(i, false)}
                      disabled={i === MAX_KEY_DATES - 1}
                      onClick={() => swap(i, i + 1)}
                      aria-label={`Move key date ${i + 1} down`}
                    >
                      Down
                    </button>
                    <button
                      type="button"
                      className="dash-btn dash-btn-ghost !h-[36px] !px-3"
                      disabled={isEmpty(i)}
                      onClick={() => clear(i)}
                      aria-label={`Clear key date ${i + 1}`}
                    >
                      Clear
                    </button>
                  </div>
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
