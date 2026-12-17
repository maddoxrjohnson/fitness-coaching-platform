"use client";

import { type KeyboardEvent, useActionState, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { type SettingsFormState, returnToTrayAction } from "@/app/app/checkin-actions";

/**
 * Takes a message out of its check-in, or undoes a dismiss. `what` tells this button from the others on the page. When
 * `removesCheckin`, a second step says so first; the server removes the check-in either way, so this is only the prompt.
 */
export default function ReturnToTray({ clientId, messageId, label = "Back to tray", what, removesCheckin = false }: { clientId: string; messageId: string; label?: string; what?: string; removesCheckin?: boolean }) {
  const [state, formAction, pending] = useActionState(returnToTrayAction, { status: "idle" } as SettingsFormState);
  const [asking, setAsking] = useState(false);
  const promptId = useId();
  const askButton = useRef<HTMLButtonElement>(null);
  const confirmButton = useRef<HTMLButtonElement>(null);
  const named = (action: string) => (what ? `${action}: ${what}` : undefined);

  // Keyboard users stay where the buttons they just used were.
  const ask = () => {
    flushSync(() => setAsking(true));
    confirmButton.current?.focus();
  };
  const keep = () => {
    flushSync(() => setAsking(false));
    askButton.current?.focus();
  };
  const escape = (e: KeyboardEvent) => {
    if (e.key === "Escape" && asking) keep();
  };

  return (
    <form action={formAction} className="flex flex-col gap-1" onKeyDown={escape}>
      <input type="hidden" name="clientId" value={clientId} />
      <input type="hidden" name="messageId" value={messageId} />
      {asking && removesCheckin ? (
        <>
          <p id={promptId} className="dash-muted m-0 text-[13px]">
            This removes the check-in. Any questionnaire goes to the tray with it.
          </p>
          <div className="flex flex-wrap gap-2">
            <button ref={confirmButton} type="submit" className="dash-btn dash-btn-primary" aria-label={named("Remove check-in")} aria-describedby={promptId} disabled={pending}>
              Remove check-in
            </button>
            <button type="button" className="dash-btn dash-btn-ghost" onClick={keep} disabled={pending}>
              Keep it
            </button>
          </div>
        </>
      ) : (
        <button ref={askButton} type={removesCheckin ? "button" : "submit"} onClick={removesCheckin ? ask : undefined} className="dash-btn dash-btn-ghost self-start" aria-label={named(label)} disabled={pending}>
          {label}
        </button>
      )}
      {state.status === "error" ? (
        <p role="alert" className="dash-err m-0">
          {state.message}
        </p>
      ) : null}
    </form>
  );
}
