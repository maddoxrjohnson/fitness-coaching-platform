"use client";

import { startTransition, useActionState, useEffect, useRef, useState } from "react";
import { type OfferSpotState, offerSpotAction } from "@/app/app/actions";

/**
 * "Offer a spot" on a waitlist entry: makes a pay link for it and shows it once, to copy and send on WhatsApp, as
 * IntakeActions shows a new intake link. Sends only the entry's id, from props. Nothing goes to the waitlister from
 * here. `offered`: the entry already has a link (live or out of time), which a new one replaces.
 */
export default function OfferSpotButton({ checkoutId, offered }: { checkoutId: string; offered: boolean }) {
  const [link, makeLink, making] = useActionState<OfferSpotState, void>(() => offerSpotAction(checkoutId), { status: "idle" });
  const [copied, setCopied] = useState<"idle" | "copied" | "selected">("idle");
  const input = useRef<HTMLInputElement>(null);
  const failed = useRef<HTMLParagraphElement>(null);

  // Next keeps a page it navigates away from (React Activity) and re-runs its effects on the way back, so focus moves
  // once per new link, never again on a return (as DeleteSeveralForm does).
  const focusedFor = useRef(link);
  useEffect(() => {
    if (link === focusedFor.current) return;
    focusedFor.current = link;
    if (link.status === "made") input.current?.focus();
    // The button was disabled while making, which left focus on the page; the error takes it instead.
    else if (link.status === "error") failed.current?.focus();
  }, [link]);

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
      <div>
        <button
          type="button"
          className="dash-btn dash-btn-ghost"
          disabled={making}
          onClick={() => {
            setCopied("idle");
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
        <div className="flex flex-col gap-2">
          <p role="status" className="dash-muted m-0 max-w-[60ch] text-[13px]">
            Pay link, shown once. Send it on WhatsApp yourself. Pressing the button again makes a new one and stops this one working.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={input}
              className="dash-input min-w-0 flex-1 basis-[260px]"
              readOnly
              value={link.url}
              aria-label="Pay link"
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
