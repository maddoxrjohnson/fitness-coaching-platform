"use client";

import { type FormEvent, startTransition, useActionState } from "react";
import { type SettingsFormState, trayAction } from "@/app/app/checkin-actions";
import { FormMessage } from "./form-bits";
import ReturnToTray from "./ReturnToTray";

export type ShownItem = {
  id: string;
  kind: "photo" | "questionnaire";
  sent: string;
  timeNote: string | null;
  text: string;
  src: string | null;
  full: string | null;
  width: number | null;
  height: number | null;
};

export type TrayDay = { date: string; label: string; why: string; items: ShownItem[] };

function ItemBody({ item }: { item: ShownItem }) {
  if (item.kind === "questionnaire") return <span className="block max-h-[180px] overflow-y-auto whitespace-pre-line [overflow-wrap:anywhere]">{item.text}</span>;
  if (!item.src || !item.full) return <span className="dash-muted block text-[13px]">Photo not stored</span>;
  return (
    <a href={item.full} target="_blank" rel="noopener" aria-label={`Photo sent ${item.sent}, full size, opens in a new tab`}>
      {/* eslint-disable-next-line @next/next/no-img-element -- coach-only photos come from /app/photos, never through next/image. */}
      <img className="block h-auto w-full rounded-[var(--radius-control)]" src={item.src} width={item.width ?? undefined} height={item.height ?? undefined} loading="lazy" alt={`Held photo sent ${item.sent}`} />
    </a>
  );
}

function Day({ clientId, day, checkins }: { clientId: string; day: TrayDay; checkins: { id: string; label: string }[] }) {
  const [state, formAction, pending] = useActionState(trayAction, { status: "idle" } as SettingsFormState);
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    // Carries the pressed button's intent. Not submitWithoutReset, whose FormData leaves the button out.
    const data = new FormData(e.currentTarget, (e.nativeEvent as SubmitEvent).submitter);
    startTransition(() => formAction(data));
  };
  const selectId = `tray-target-${day.date}`;
  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <input type="hidden" name="clientId" value={clientId} />
      <div>
        <h3 className="m-0 text-[14px] font-semibold">{day.label}</h3>
        <p className="dash-muted m-0 text-[13px]">{day.why}</p>
      </div>
      <ul className="m-0 grid list-none grid-cols-2 gap-4 p-0 sm:grid-cols-3 lg:grid-cols-4">
        {day.items.map((m) => (
          <li key={m.id} className="flex min-w-0 flex-col gap-1.5">
            <ItemBody item={m} />
            <label className="flex items-center gap-2 text-[13px]">
              <input type="checkbox" name="messageId" value={m.id} defaultChecked />
              {m.sent}
            </label>
            {m.timeNote ? <span className="dash-muted text-[13px]">Time: {m.timeNote}</span> : null}
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-0 flex-[1_1_240px]">
          <label className="mb-1 block text-[13px] font-semibold" htmlFor={selectId}>
            Attach to
          </label>
          <select id={selectId} name="target" defaultValue="" className="dash-input">
            <option value="">Choose a check-in</option>
            <option value="new">New check-in for this day</option>
            {checkins.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
        </div>
        <button type="submit" name="intent" value="attach" className="dash-btn dash-btn-primary" disabled={pending}>
          Attach ticked
        </button>
        <button type="submit" name="intent" value="dismiss" className="dash-btn dash-btn-ghost" disabled={pending}>
          Dismiss ticked
        </button>
      </div>
      <FormMessage state={state.status === "error" ? state : { status: "idle" }} />
    </form>
  );
}

/** Messages the importer would not place. Nothing here counts until the coach attaches it; both moves can be undone. */
export default function HoldingTray({ clientId, days, dismissed, checkins }: { clientId: string; days: TrayDay[]; dismissed: ShownItem[]; checkins: { id: string; label: string }[] }) {
  return (
    <section id="holding-tray" className="flex scroll-mt-4 flex-col gap-4">
      <div>
        <h2 className="m-0 mb-1 text-[14px] font-semibold">Holding tray</h2>
        <p className="dash-muted m-0 text-[13px]">Nothing here counts as a check-in until you attach it.</p>
      </div>
      {days.map((d) => (
        <Day key={d.date} clientId={clientId} day={d} checkins={checkins} />
      ))}
      {days.length === 0 ? <p className="dash-muted m-0">Nothing held.</p> : null}
      {dismissed.length > 0 ? (
        <details>
          <summary className="cursor-pointer text-[13px]">Dismissed ({dismissed.length})</summary>
          <ul className="m-0 mt-3 grid list-none grid-cols-2 gap-4 p-0 sm:grid-cols-3 lg:grid-cols-4">
            {dismissed.map((m) => (
              <li key={m.id} className="flex min-w-0 flex-col gap-1.5">
                <ItemBody item={m} />
                <span className="dash-muted text-[13px]">{m.sent}</span>
                <ReturnToTray clientId={clientId} messageId={m.id} label="Put back" />
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}
