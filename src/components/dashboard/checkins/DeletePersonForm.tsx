"use client";

import { useActionState, useState } from "react";
import { deleteClientAction } from "@/app/app/pipeline-actions";
import type { SettingsFormState } from "@/app/app/form-state";
import { normalName } from "@/lib/people/confirm-name";
import type { DeletionCounts } from "@/lib/people/delete";
import { plural } from "@/lib/plural";
import { FormMessage, submitWithoutReset } from "./form-bits";

/** "Delete this person": what goes, what stays, and a type-the-name confirm. Refused states show instead of the form. */
export default function DeletePersonForm({
  clientId,
  name,
  counts,
  sheetFileId,
  refusals,
}: {
  clientId: string;
  name: string;
  counts: DeletionCounts;
  sheetFileId: string | null;
  refusals: string[];
}) {
  const [state, formAction, pending] = useActionState(deleteClientAction, { status: "idle" } as SettingsFormState);
  const [typed, setTyped] = useState("");
  const matches = normalName(typed) !== "" && normalName(typed) === normalName(name);

  return (
    <section id="delete" className="dash-panel flex flex-col gap-3 p-5">
      <h2 className="m-0 text-[14px] font-semibold">Delete this person</h2>
      <p className="dash-muted m-0 max-w-[60ch] text-[13px]">
        Deletes {name} and everything the app holds about them. This cannot be undone.
      </p>
      <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[14px]">
        <li>
          {plural(counts.checkins, "check-in")}, {plural(counts.messages, "message")} and {plural(counts.photos, "photo")}
        </li>
        <li>{plural(counts.planVersions, "plan version")}</li>
        <li>
          {plural(counts.applications, "application")} and {plural(counts.checkouts, "checkout")}
        </li>
        <li>{plural(counts.intakes, "intake and waiver", "intakes and waivers")}</li>
        <li>{plural(counts.questions, "question")} sent from the site under their email</li>
      </ul>
      <p className="dash-muted m-0 max-w-[60ch] text-[13px]">
        {counts.paymentsKept > 0
          ? `${plural(counts.paymentsKept, "payment is", "payments are")} kept for tax records, with nothing that says who paid. `
          : ""}
        Nothing in Stripe changes.
        {sheetFileId ? " The workbook in Google Drive is not deleted: trash it yourself afterwards." : ""}
      </p>
      {sheetFileId ? (
        <p className="m-0 text-[14px]">
          <a className="underline underline-offset-4" href={`https://docs.google.com/spreadsheets/d/${sheetFileId}`} target="_blank" rel="noreferrer">
            Open the workbook
          </a>
        </p>
      ) : null}
      {refusals.length > 0 ? (
        refusals.map((r) => (
          <p key={r} role="alert" className="dash-err m-0">
            {r}
          </p>
        ))
      ) : (
        <form onSubmit={submitWithoutReset(formAction)} className="flex flex-col gap-3">
          <input type="hidden" name="clientId" value={clientId} />
          <label className="flex w-[320px] max-w-full flex-col gap-1">
            <span className="dash-muted text-[13px]">Type {name} to confirm</span>
            <input className="dash-input" name="confirmName" autoComplete="off" spellCheck={false} value={typed} onChange={(e) => setTyped(e.target.value)} />
          </label>
          <div>
            <button type="submit" className="dash-btn dash-btn-danger" disabled={pending || !matches}>
              {pending ? "Deleting" : "Delete this person"}
            </button>
          </div>
          <FormMessage state={state} />
        </form>
      )}
    </section>
  );
}
