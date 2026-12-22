"use client";

import { startTransition, useActionState } from "react";
import { type IntakeLinkState, type IntakeReadState, markIntakeReadAction, newIntakeLinkAction } from "@/app/app/intake-actions";
import { FormError } from "./checkins/form-bits";
import LinkToCopy, { useLinkToCopy } from "./LinkToCopy";
import { useOnChange } from "./use-on-change";

/**
 * "Mark read" and "New intake link" on the Intake panel. Both send what came in props (the client id, and the sent time
 * of the intake shown), never anything read from the page. A new link is shown once, to copy and send on WhatsApp;
 * nothing goes to the client from here. `headingId` is the panel heading, which takes focus once marked read.
 */
export default function IntakeActions({
  clientId,
  unreadUpTo,
  canMakeLink,
  hasIntake,
  headingId,
}: {
  clientId: string;
  /** The shown intake's sent time (ISO) while any intake is unread, else null. */
  unreadUpTo: string | null;
  canMakeLink: boolean;
  hasIntake: boolean;
  headingId: string;
}) {
  const [read, markRead, marking] = useActionState<IntakeReadState, void>(
    () => (unreadUpTo ? markIntakeReadAction(clientId, unreadUpTo) : Promise.resolve({ status: "idle" as const })),
    { status: "idle" },
  );
  const [link, makeLink, making] = useActionState<IntakeLinkState, void>(() => newIntakeLinkAction(clientId), { status: "idle" });
  const { reset, ...toCopy } = useLinkToCopy();

  useOnChange(read, () => {
    if (read.status === "saved") document.getElementById(headingId)?.focus();
  });
  useOnChange(link, () => {
    if (link.status === "made") toCopy.input.current?.focus();
  });

  if (!unreadUpTo && !canMakeLink && read.status === "idle" && link.status === "idle") return null;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-3">
        {unreadUpTo ? (
          <button type="button" className="dash-btn dash-btn-ghost" disabled={marking} onClick={() => startTransition(() => markRead())}>
            {marking ? "Marking" : "Mark read"}
          </button>
        ) : null}
        {canMakeLink ? (
          <button
            type="button"
            className="dash-btn dash-btn-ghost"
            disabled={making}
            onClick={() => {
              reset();
              startTransition(() => makeLink());
            }}
          >
            {making ? "Making" : "New intake link"}
          </button>
        ) : null}
      </div>
      {read.status === "saved" ? (
        <p role="status" className="dash-muted m-0 text-[13px]">
          {read.message}
        </p>
      ) : (
        <FormError state={read} />
      )}
      {canMakeLink && link.status === "idle" ? (
        <p className="dash-muted m-0 max-w-[60ch] text-[13px]">
          {hasIntake ? "Their latest payment has no intake form yet." : "No intake form yet."} A new link stops any older one working.
        </p>
      ) : null}
      <FormError state={link} />
      {link.status === "made" && link.url ? (
        <LinkToCopy url={link.url} label="New intake link" {...toCopy}>
          New link, shown once. Send it on WhatsApp yourself.
        </LinkToCopy>
      ) : null}
    </div>
  );
}
