"use client";

import { deleteApplicationAction } from "@/app/app/pipeline-actions";
import { normalName } from "@/lib/people/confirm-name";
import ConfirmDeleteForm from "../ConfirmDeleteForm";

/** Deletes an applicant who never became a client, behind a type-the-name confirm. */
export default function DeleteApplicationForm({ id, name }: { id: string; name: string }) {
  return (
    <ConfirmDeleteForm
      id={id}
      action={deleteApplicationAction}
      summary="Delete this application"
      text="Deletes this application, any other application with the same email, and any checkout they started but did not pay. This cannot be undone."
      ask={`Type ${name} to confirm`}
      matches={(typed) => normalName(typed) !== "" && normalName(typed) === normalName(name)}
    />
  );
}
