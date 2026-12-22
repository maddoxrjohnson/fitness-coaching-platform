"use client";

import { useActionState, useState } from "react";
import type { SettingsFormState } from "@/app/app/form-state";
import { linkSheetAction } from "@/app/app/sheet-actions";
import { FormMessage, submitWithoutReset } from "./form-bits";

/**
 * Links a sheet made before the app; once the client has a sheet, only a link to it shows. `heading` false leaves out
 * its own heading, where the page gives one (Bring in sheet's step).
 */
export default function LinkSheetForm({ clientId, sheetFileId, heading = true }: { clientId: string; sheetFileId: string | null; heading?: boolean }) {
  const [state, formAction, pending] = useActionState(linkSheetAction, { status: "idle" } as SettingsFormState);
  // Controlled and submitted without a form reset (see submitWithoutReset), so a pasted link stays after a refusal.
  const [link, setLink] = useState("");

  if (sheetFileId) {
    return (
      <div className="flex flex-col gap-3">
        {heading ? <h2 className="m-0 text-[14px] font-semibold">Client sheet</h2> : null}
        <p className="m-0 text-[14px]">
          <a className="underline underline-offset-4" href={`https://docs.google.com/spreadsheets/d/${sheetFileId}/edit`} target="_blank" rel="noreferrer">
            Open the client&apos;s sheet in Google Sheets
          </a>
        </p>
        <FormMessage state={state} />
      </div>
    );
  }

  return (
    <form onSubmit={submitWithoutReset(formAction)} className="flex flex-col gap-3">
      {heading ? <h2 className="m-0 text-[14px] font-semibold">Client sheet</h2> : null}
      <p className="dash-muted m-0 max-w-[60ch] text-[13px]">
        For a sheet made before the app. Linking only reads it; the file and its sharing stay as they are.
      </p>
      <input type="hidden" name="clientId" value={clientId} />
      <label className="flex w-[420px] max-w-full flex-col gap-1">
        <span className="dash-muted text-[13px]">Link to the sheet</span>
        <input
          className="dash-input"
          name="sheetLink"
          autoComplete="off"
          maxLength={2000}
          placeholder="https://docs.google.com/spreadsheets/d/..."
          value={link}
          onChange={(e) => setLink(e.target.value)}
        />
      </label>
      <div>
        <button type="submit" className="dash-btn dash-btn-primary" disabled={pending}>
          {pending ? "Linking" : "Link sheet"}
        </button>
      </div>
      <FormMessage state={state} />
    </form>
  );
}
