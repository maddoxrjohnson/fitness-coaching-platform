"use client";

import { useActionState } from "react";
import { type DraftFormState, type RefreshTrackerFormState, type UpdateSheetFormState, makeDraftAction, refreshTrackerAction, updateSheetAction } from "@/app/app/sheet-actions";
import { plural } from "@/lib/plural";

/** The client's sheet: make the private draft once, then push later plan and setup changes into that same file. */
export default function ClientSheet({
  clientId,
  sheetFileId,
  planVersion,
  sheetPlanVersion,
  sheetWritten,
  trackerRead,
  trackerIgnored,
}: {
  clientId: string;
  sheetFileId: string | null;
  /** The latest saved plan version; null before a plan is saved. */
  planVersion: number | null;
  sheetPlanVersion: number | null;
  /** When the sheet was last written, already formatted for the coach; null if not recorded. */
  sheetWritten: string | null;
  /** When the Daily Tracker was last read, already formatted for the coach; null before the first read. */
  trackerRead: string | null;
  /** Entries in that read that were not usable numbers. */
  trackerIgnored: number;
}) {
  // Separate states, so a message from one never shows as the other's.
  const [made, makeAction, making] = useActionState(makeDraftAction, { status: "idle" } as DraftFormState);
  const [updated, updateAction, updating] = useActionState(updateSheetAction, { status: "idle" } as UpdateSheetFormState);
  const [tracker, trackerAction, reading] = useActionState(refreshTrackerAction, { status: "idle" } as RefreshTrackerFormState);
  const hasPlan = planVersion !== null;

  return (
    <div>
      <h2 className="m-0 mb-1 text-[14px] font-semibold">Client sheet</h2>
      {sheetFileId ? (
        <>
          <p className="m-0 text-[14px]">
            <a className="underline underline-offset-4" href={`https://docs.google.com/spreadsheets/d/${sheetFileId}/edit`} target="_blank" rel="noreferrer">
              Open it in Google Sheets
            </a>
            .
          </p>
          <p className="m-0 mt-1 text-[14px]">
            {sheetPlanVersion === null
              ? "Sheet's plan version unknown."
              : `Sheet shows plan v${sheetPlanVersion}${sheetWritten ? `, written ${sheetWritten}` : ""}.`}
            {hasPlan && sheetPlanVersion !== null && planVersion > sheetPlanVersion ? ` The saved plan is v${planVersion}; the sheet is out of date.` : ""}
          </p>
          <form action={updateAction} className="mt-3">
            <input type="hidden" name="clientId" value={clientId} />
            <button type="submit" className="dash-btn dash-btn-ghost" disabled={updating || !hasPlan}>
              {updating ? "Updating sheet…" : "Update sheet from saved plan"}
            </button>
            {!hasPlan ? <span className="dash-muted ml-3 text-[13px]">Save a plan first.</span> : null}
          </form>
          <p className="dash-muted m-0 mt-2 text-[13px]">
            Press it again after a check-in day, start date, show date, time zone or clock change.
          </p>
          {updated.message ? (
            <p className={updated.status === "error" ? "dash-err" : "dash-muted"} role="status">
              {updated.message}
            </p>
          ) : null}
          <form action={trackerAction} className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1">
            <input type="hidden" name="clientId" value={clientId} />
            <button type="submit" className="dash-btn dash-btn-ghost" disabled={reading}>
              {reading ? "Reading tracker…" : "Refresh tracker"}
            </button>
            <span className="dash-muted text-[13px]">{trackerRead ? `Tracker read ${trackerRead}.` : "Tracker not read yet."}</span>
          </form>
          {trackerIgnored > 0 ? (
            <p className="dash-muted m-0 mt-2 text-[13px]">{`${plural(trackerIgnored, "entry", "entries")} could not be used.`}</p>
          ) : null}
          {tracker.message ? (
            <p className="dash-err" role="status">
              {tracker.message}
            </p>
          ) : null}
        </>
      ) : (
        <>
          <p className="dash-muted m-0 mb-3 text-[13px]">
            Makes a private copy in your Drive. Nothing is shared.
          </p>
          <form action={makeAction}>
            <input type="hidden" name="clientId" value={clientId} />
            <button type="submit" className="dash-btn dash-btn-ghost" disabled={making || !hasPlan}>
              {making ? "Making draft…" : "Make draft sheet"}
            </button>
            {!hasPlan ? <span className="dash-muted ml-3 text-[13px]">Save a plan first.</span> : null}
          </form>
          {trackerRead ? <p className="dash-muted m-0 mt-2 text-[13px]">{`Tracker read ${trackerRead}.`}</p> : null}
        </>
      )}
      {made.message ? (
        <p className={made.status === "error" ? "dash-err" : "dash-muted"} role="status">
          {made.message}
        </p>
      ) : null}
    </div>
  );
}
