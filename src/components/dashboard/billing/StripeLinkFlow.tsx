"use client";

import { type ReactNode, useEffect, useId, useReducer, useRef, useTransition } from "react";
import { findStripeAction, previewStripeLinkAction, saveStripeLinkAction } from "@/app/app/billing-link-actions";
import { fmtDate, money } from "./format";
import { type Found, allMonths, flowFor, flowReducer, initialFlow, monthsEdit, monthsValue, previewCurrent, validMonths } from "./link-flow";

const KIND_LABELS = { monthly: "Monthly", upfront: "One-off" } as const;
const SUB_LABELS = { active: "Active", cancelling: "Set to cancel", past_due: "Past due", unpaid: "Unpaid", ended: "Ended" } as const;

/** "2 paid invoices, 1 one-off payment, 1 subscription". */
function counts(c: { paidInvoices: number; oneOffs: number; subscriptions: number }): string {
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  return [n(c.paidInvoices, "paid invoice", "paid invoices"), n(c.oneOffs, "one-off payment", "one-off payments"), n(c.subscriptions, "subscription", "subscriptions")].join(", ");
}

/**
 * The customers found, as radios: "No customer" unless the client is already linked, one linked to another client
 * disabled and named, and for a linked client every customer but its own disabled. A client whose customer was deleted
 * in Stripe is shown as an unlinked one, with a line saying why. While a request runs a pick is
 * ignored rather than the radios disabled, so keyboard focus is never dropped.
 */
export function CustomerChoices({ found, name, customerId, busy, onPick }: { found: Found; name: string; customerId: string | null; busy: boolean; onPick: (id: string | null) => void }) {
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0" aria-busy={busy || undefined}>
      <legend className="mb-1 p-0 text-[13px] font-semibold">Customer</legend>
      {found.goneCustomerId ? (
        <p className="dash-muted m-0 text-[13px]">
          This client&apos;s Stripe customer was deleted in Stripe. Pick another customer to link instead, or No customer to add guest payments only.
        </p>
      ) : found.fixedCustomerId ? (
        <p className="dash-muted m-0 text-[13px]">This client is linked to the customer below; Refresh reads it again.</p>
      ) : null}
      {!found.fixedCustomerId ? (
        <label className="flex items-start gap-2 text-[14px]">
          <input type="radio" name={name} checked={customerId === null} onChange={() => (busy ? undefined : onPick(null))} />
          <span>No customer (guest payments only)</span>
        </label>
      ) : null}
      {found.customers.map((c) => {
        const disabled = c.linkedTo !== null || (found.fixedCustomerId !== null && c.id !== found.fixedCustomerId);
        return (
          <label key={c.id} className="flex min-w-0 items-start gap-2 text-[14px]">
            <input type="radio" name={name} checked={customerId === c.id} disabled={disabled} onChange={() => (busy ? undefined : onPick(c.id))} />
            <span className="flex min-w-0 flex-col [overflow-wrap:anywhere]">
              <span>
                {c.name ?? "No name"}
                {c.email ? <span className="dash-muted"> · {c.email}</span> : null}
              </span>
              <span className="dash-muted text-[13px]">
                Made {fmtDate(c.createdOn)}; {counts(c)}
              </span>
              {c.linkedTo ? <span className="dash-err text-[13px]">Linked to {c.linkedTo}</span> : null}
            </span>
          </label>
        );
      })}
      {found.customers.length === 0 ? <p className="dash-muted m-0 text-[13px]">No customer has this client&apos;s email or name.</p> : null}
    </fieldset>
  );
}

/** The guest payments found, as checkboxes; one already recorded, here or for another client, cannot be ticked. */
export function GuestChoices({ found, guests, busy, onToggle }: { found: Found; guests: string[]; busy: boolean; onToggle: (sessionId: string, on: boolean) => void }) {
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0" aria-busy={busy || undefined}>
      <legend className="mb-1 p-0 text-[13px] font-semibold">Guest payments (paid without a customer)</legend>
      {found.guestPayments.length === 0 ? <p className="dash-muted m-0 text-[13px]">None found under these emails.</p> : null}
      {found.guestPayments.map((g) => {
        const blocked = g.recorded || g.recordedElsewhere;
        return (
          <label key={g.sessionId} className="flex min-w-0 items-start gap-2 text-[14px]">
            <input type="checkbox" checked={guests.includes(g.sessionId)} disabled={blocked} onChange={(e) => (busy ? undefined : onToggle(g.sessionId, e.target.checked))} />
            <span className="flex min-w-0 flex-col [overflow-wrap:anywhere]">
              <span>
                {fmtDate(g.paidOn)}, {money(g.amountCents, g.currency)}
                {g.email ? <span className="dash-muted"> · {g.email}</span> : null}
              </span>
              {g.recorded ? <span className="dash-muted text-[13px]">Already recorded</span> : null}
              {g.recordedElsewhere ? <span className="dash-err text-[13px]">Recorded for another client</span> : null}
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}

/**
 * A button that is never disabled while a request runs or its step is not ready (either could change under the coach's
 * focus and drop it): it says so with aria-disabled and ignores presses. `off` disables it only for a reason the coach
 * changes from another control (an empty paste box, nothing chosen).
 */
function FlowButton({
  busy,
  off = false,
  primary = false,
  describedBy,
  onPress,
  children,
}: {
  busy: boolean;
  off?: boolean;
  primary?: boolean;
  describedBy?: string;
  onPress: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={`dash-btn ${primary ? "dash-btn-primary" : "dash-btn-ghost"}`}
      disabled={off}
      aria-disabled={busy || undefined}
      aria-describedby={describedBy}
      onClick={() => (busy || off ? undefined : onPress())}
    >
      {children}
    </button>
  );
}

/**
 * Link to Stripe (or Refresh from Stripe) on the Billing panel, inline: find the client's customer and guest payments,
 * preview what would be recorded with a months box per one-off, then save. Nothing changes in Stripe. Each step's
 * heading takes focus when it opens; one alert shows the latest refusal. Save opens only while the preview shown is the
 * one for the months in the boxes. The server re-reads Stripe on Save, so what is recorded never comes from this page
 * beyond the ids and months. The state belongs to this client (see link-flow.ts).
 */
export default function StripeLinkFlow({ clientId, mode }: { clientId: string; mode: "link" | "refresh" }) {
  const [stored, dispatch] = useReducer(flowReducer, clientId, initialFlow);
  const state = flowFor(stored, clientId);
  const [pending, startTransition] = useTransition();
  const seq = useRef(stored.seq);
  /** The request number of the latest Save, so the months boxes can tell a running Save from a running preview. */
  const saveSeq = useRef<number | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const openRef = useRef<HTMLButtonElement>(null);
  const flowId = useId();
  const pasteId = useId();
  const staleId = useId();
  const label = mode === "link" ? "Link to Stripe" : "Refresh from Stripe";
  const title = state.title || label;

  useEffect(() => {
    if (state.step !== "closed") headingRef.current?.focus();
  }, [state.step]);

  /** Starts a request; its answer counts only while it is still the latest for this client. */
  const request = (run: (n: number) => Promise<void>, openTitle?: string): number => {
    const n = (seq.current = Math.max(seq.current, stored.seq) + 1);
    dispatch({ type: "request", clientId, seq: n, title: openTitle });
    startTransition(() => run(n));
    return n;
  };

  const find = (picked: string | null, openTitle?: string) =>
    request(async (n) => {
      const res = await findStripeAction({ clientId, customerId: picked });
      dispatch(res.status === "error" ? { type: "failed", clientId, seq: n, message: res.message } : { type: "found", clientId, seq: n, found: res });
    }, openTitle);

  const preview = (months: Record<string, number>) =>
    request(async (n) => {
      const res = await previewStripeLinkAction({ clientId, customerId: state.customerId, guestSessionIds: state.guests, months });
      dispatch(res.status === "error" ? { type: "failed", clientId, seq: n, message: res.message } : { type: "previewed", clientId, seq: n, preview: res });
    });

  const save = () => {
    const months = allMonths(state.monthsText);
    if (!months) return;
    saveSeq.current = request(async (n) => {
      const res = await saveStripeLinkAction({ clientId, customerId: state.customerId, guestSessionIds: state.guests, months });
      dispatch(res.status === "error" ? { type: "failed", clientId, seq: n, message: res.message } : { type: "saved", clientId, seq: n, message: res.message });
    });
  };

  const changeMonths = (id: string, text: string) => {
    // Ignored while Save runs, as the radios are; while a preview runs the edit goes through (see monthsEdit).
    const edit = monthsEdit(state.monthsText, id, text, pending && saveSeq.current === seq.current);
    if (!edit.accept) return;
    dispatch({ type: "months", id, text });
    // Once every box is valid the preview runs again, so the paid-through shown is the one Save writes.
    if (edit.preview) preview(edit.preview);
  };

  const close = () => {
    dispatch({ type: "close" });
    // The flow's container goes, so focus goes back to the button that opened it.
    setTimeout(() => openRef.current?.focus(), 0);
  };

  const current = previewCurrent(state);
  const heading = (text: string) => (
    <h3 ref={headingRef} tabIndex={-1} className="m-0 text-[14px] font-semibold outline-offset-4">
      {text}
    </h3>
  );
  const alert = state.error ? (
    <p role="alert" className="dash-err m-0 [overflow-wrap:anywhere]">
      {state.error}
    </p>
  ) : null;

  if (state.step === "closed") {
    return (
      <div className="flex flex-col gap-2">
        <div>
          <button ref={openRef} type="button" className="dash-btn dash-btn-ghost" aria-disabled={pending || undefined} onClick={() => (pending ? undefined : find(null, label))}>
            {pending ? "Searching Stripe…" : label}
          </button>
        </div>
        {alert}
      </div>
    );
  }

  const found = state.found;
  const p = state.preview;
  return (
    <div role="group" aria-label={title} aria-busy={pending || undefined} className="dash-panel flex min-w-0 flex-col gap-4 p-4" onKeyDown={(e) => (e.key === "Escape" && !pending ? close() : undefined)}>
      {state.step === "find" && found ? (
        <>
          {heading(`${title}: choose what is theirs`)}
          <CustomerChoices
            found={found}
            name={`${flowId}-customer`}
            customerId={state.customerId}
            busy={pending}
            onPick={(id) => {
              dispatch({ type: "pick", customerId: id });
              // Searched again with it, so guest payments under its email show too.
              if (id) find(id);
            }}
          />

          {!found.fixedCustomerId ? (
            <div className="flex flex-wrap items-end gap-2">
              <label htmlFor={pasteId} className="flex min-w-0 flex-col gap-1">
                <span className="dash-muted text-[13px]">Or paste a Stripe customer id (cus_…)</span>
                <input id={pasteId} className="dash-input" value={state.pasted} spellCheck={false} autoComplete="off" onChange={(e) => dispatch({ type: "paste", text: e.target.value })} />
              </label>
              <FlowButton busy={pending} off={state.pasted.trim() === ""} onPress={() => find(state.pasted.trim())}>
                Search
              </FlowButton>
            </div>
          ) : null}

          <GuestChoices found={found} guests={state.guests} busy={pending} onToggle={(sessionId, on) => dispatch({ type: "toggle", sessionId, on })} />

          <div className="flex flex-wrap gap-2">
            {/* Boxes the coach already filled keep their months; an invalid one is left for the preview to guess. */}
            <FlowButton busy={pending} primary off={state.customerId === null && state.guests.length === 0} onPress={() => preview(validMonths(state.monthsText))}>
              {pending ? "Reading Stripe…" : "Preview"}
            </FlowButton>
            <FlowButton busy={pending} onPress={close}>
              Cancel
            </FlowButton>
          </div>
        </>
      ) : null}

      {state.step === "preview" && p ? (
        <>
          {heading("Preview")}
          {p.add.length === 0 ? <p className="m-0 text-[14px]">No new payments to record.</p> : null}
          {p.add.length > 0 ? (
            <ul className="m-0 flex list-none flex-col gap-2 p-0 text-[14px]">
              {p.add.map((row) => (
                <li key={row.id} className="flex min-w-0 flex-col gap-1">
                  <span className="flex flex-wrap gap-x-4">
                    <span>{fmtDate(row.paidOn)}</span>
                    <span className="dash-muted">{KIND_LABELS[row.kind]}</span>
                    <span>{money(row.amountCents, row.currency)}</span>
                    <span className="dash-muted">covers to {fmtDate(row.paidThrough)}</span>
                  </span>
                  {row.kind === "upfront" && row.id in state.monthsText ? (
                    <label className="flex flex-wrap items-center gap-2">
                      <span className="dash-muted text-[13px]">
                        Months covered by the {money(row.amountCents, row.currency)} payment of {fmtDate(row.paidOn)}
                      </span>
                      <span className="w-[5.5rem] shrink-0">
                        <input
                          className="dash-input"
                          type="number"
                          inputMode="numeric"
                          min={1}
                          max={48}
                          step={1}
                          value={state.monthsText[row.id]}
                          aria-invalid={monthsValue(state.monthsText[row.id]) === null ? true : undefined}
                          aria-busy={pending || undefined}
                          aria-describedby={current ? undefined : staleId}
                          onChange={(e) => changeMonths(row.id, e.target.value)}
                        />
                      </span>
                    </label>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
          {p.alreadyRecorded > 0 ? (
            <p className="dash-muted m-0 text-[13px]">
              {p.alreadyRecorded} payment{p.alreadyRecorded === 1 ? " is" : "s are"} already recorded and skipped.
            </p>
          ) : null}
          {p.subscriptions.length > 0 ? (
            <div>
              <h4 className="dash-muted m-0 mb-1 text-[13px] font-normal">Subscriptions</h4>
              <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[14px]">
                {p.subscriptions.map((s) => (
                  <li key={s.id}>
                    {SUB_LABELS[s.status]}
                    {s.endsOn ? ` (${s.status === "ended" ? "ended" : "ends"} ${fmtDate(s.endsOn)})` : ""}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <p className="m-0 text-[14px]">
            Paid through after saving: <strong>{p.paidThrough ? fmtDate(p.paidThrough) : "nothing paid"}</strong>
          </p>
          {current ? null : (
            <p id={staleId} className="dash-muted m-0 text-[13px]">
              {allMonths(state.monthsText) ? "This preview is for other months. Update the preview to save." : "Enter months covered from 1 to 48 in every box to update the preview."}
            </p>
          )}
          <p className="m-0 text-[14px] font-semibold">
            Records {p.add.length} payment{p.add.length === 1 ? "" : "s"}. Nothing changes in Stripe.
          </p>
          <div className="flex flex-wrap gap-2">
            <FlowButton busy={pending || !current} primary describedBy={current ? undefined : staleId} onPress={save}>
              {pending ? "Working…" : "Save"}
            </FlowButton>
            <FlowButton busy={pending || current || !allMonths(state.monthsText)} onPress={() => preview(allMonths(state.monthsText)!)}>
              Update preview
            </FlowButton>
            <FlowButton busy={pending} onPress={() => dispatch({ type: "back" })}>
              Back
            </FlowButton>
            <FlowButton busy={pending} onPress={close}>
              Cancel
            </FlowButton>
          </div>
        </>
      ) : null}

      {state.step === "done" ? (
        <>
          {heading(title)}
          <p role="status" className="m-0 text-[14px] font-semibold">
            {state.saved}
          </p>
          <div>
            <FlowButton busy={false} onPress={close}>
              Close
            </FlowButton>
          </div>
        </>
      ) : null}

      {alert}
    </div>
  );
}
