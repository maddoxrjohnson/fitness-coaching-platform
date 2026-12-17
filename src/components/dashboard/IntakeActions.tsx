"use client";

import { startTransition, useActionState, useEffect, useRef, useState } from "react";
import { type IntakeLinkState, type IntakeReadState, markIntakeReadAction, newIntakeLinkAction } from "@/app/app/actions";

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
  const [copied, setCopied] = useState<"idle" | "copied" | "selected">("idle");
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (read.status === "saved") document.getElementById(headingId)?.focus();
  }, [read, headingId]);

  useEffect(() => {
    if (link.status === "made") input.current?.focus();
  }, [link]);

  if (!unreadUpTo && !canMakeLink && read.status === "idle" && link.status === "idle") return null;

  // Without clipboard access (an http page, or refused), the link is selected for the coach to copy by hand.
  const copy = (url: string) => {
    const selectIt = () => {
      input.current?.focus();
      input.current?.select();
      setCopied("selected");
    };
    const write = navigator.clipboard?.writeText(url);
    if (!write) return selectIt();
    write.then(() => setCopied("copied")).catch(selectIt);
  };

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
              setCopied("idle");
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
      ) : read.status === "error" ? (
        <p role="alert" className="dash-err m-0">
          {read.message}
        </p>
      ) : null}
      {canMakeLink && link.status === "idle" ? (
        <p className="dash-muted m-0 max-w-[60ch] text-[13px]">
          {hasIntake ? "Their latest payment has no intake form yet." : "No intake form yet."} A new link stops any older one working.
        </p>
      ) : null}
      {link.status === "error" ? (
        <p role="alert" className="dash-err m-0">
          {link.message}
        </p>
      ) : null}
      {link.status === "made" && link.url ? (
        <div className="flex flex-col gap-2">
          <p role="status" className="dash-muted m-0 max-w-[60ch] text-[13px]">
            New link, shown once. Send it on WhatsApp yourself.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={input}
              className="dash-input min-w-0 flex-1 basis-[260px]"
              readOnly
              value={link.url}
              aria-label="New intake link"
              onFocus={(e) => e.currentTarget.select()}
            />
            <button type="button" className="dash-btn dash-btn-ghost" onClick={() => copy(link.url!)}>
              {copied === "copied" ? "Copied" : "Copy"}
            </button>
          </div>
          {copied === "selected" ? <p className="dash-muted m-0 text-[13px]">Selected. Copy it with Ctrl+C.</p> : null}
        </div>
      ) : null}
    </div>
  );
}
