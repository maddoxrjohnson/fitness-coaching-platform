"use client";

import { startTransition, useActionState, useRef } from "react";
import { type OfferSpotState, offerSpotAction } from "@/app/app/question-actions";
import LinkToCopy, { useLinkToCopy } from "../LinkToCopy";
import { useOnChange } from "../use-on-change";

/**
 * "Offer a spot" on a waitlist entry: makes a pay link for it and shows it once, to copy and send on WhatsApp, as
 * IntakeActions shows a new intake link. Sends only the entry's id, from props. Nothing goes to the waitlister from
 * here. `offered`: the entry already has a link (live or out of time), which a new one replaces.
 */
export default function OfferSpotButton({ checkoutId, offered }: { checkoutId: string; offered: boolean }) {
  const [link, makeLink, making] = useActionState<OfferSpotState, void>(() => offerSpotAction(checkoutId), { status: "idle" });
  const { reset, ...toCopy } = useLinkToCopy();
  const failed = useRef<HTMLParagraphElement>(null);

  useOnChange(link, () => {
    if (link.status === "made") toCopy.input.current?.focus();
    // The button was disabled while making, which left focus on the page; the error takes it instead.
    else if (link.status === "error") failed.current?.focus();
  });

  return (
    <div className="flex flex-col gap-2">
      <div>
        <button
          type="button"
          className="dash-btn dash-btn-ghost"
          disabled={making}
          onClick={() => {
            reset();
            startTransition(() => makeLink());
          }}
        >
          {making ? "Making" : offered ? "New pay link" : "Offer a spot"}
        </button>
      </div>
      {link.status === "idle" ? (
        <p className="dash-muted m-0 max-w-[60ch] text-[13px]">
          {offered
            ? "Makes a new pay link that works for 14 days. The old link stops working."
            : "Makes a pay link for this person that works for 14 days. Nothing is sent to them."}
        </p>
      ) : null}
      {link.status === "error" ? (
        <p ref={failed} tabIndex={-1} role="alert" className="dash-err m-0 outline-none">
          {link.message}
        </p>
      ) : null}
      {link.status === "made" && link.url ? (
        <LinkToCopy url={link.url} label="Pay link" {...toCopy}>
          Pay link, shown once. Send it on WhatsApp yourself. Pressing the button again makes a new one and stops this one working.
        </LinkToCopy>
      ) : null}
    </div>
  );
}
