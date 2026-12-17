"use client";

import { useActionState } from "react";
import { type ConvertFormState, convertApplicationAction, linkApplicationAction } from "@/app/app/actions";

/** Convert to client. When a client already has this email, offers to link the application to that client instead. */
export default function ConvertForm({ id }: { id: string }) {
  const [state, convert, converting] = useActionState(convertApplicationAction, { status: "idle" } as ConvertFormState);
  const [linked, link, linking] = useActionState(linkApplicationAction, { status: "idle" } as ConvertFormState);

  return (
    <div className="flex flex-col gap-2">
      <form action={convert}>
        <input type="hidden" name="id" value={id} />
        <button type="submit" className="dash-btn dash-btn-primary" disabled={converting}>
          Convert to client
        </button>
      </form>
      {state.status === "duplicate" && state.clientId ? (
        <div role="status" className="flex flex-wrap items-center gap-3">
          <p className="dash-err m-0">{state.message}</p>
          <form action={link}>
            <input type="hidden" name="id" value={id} />
            <input type="hidden" name="clientId" value={state.clientId} />
            <button type="submit" className="dash-btn dash-btn-ghost" disabled={linking}>
              Link to that client
            </button>
          </form>
        </div>
      ) : null}
      {state.status === "error" ? (
        <p role="alert" className="dash-err m-0">
          {state.message}
        </p>
      ) : null}
      {linked.status === "error" ? (
        <p role="alert" className="dash-err m-0">
          {linked.message}
        </p>
      ) : null}
    </div>
  );
}
