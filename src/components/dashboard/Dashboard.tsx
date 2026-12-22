import Link from "next/link";
import { connection } from "next/server";
import { getDb } from "@/db/client";
import { requireCoach } from "@/lib/auth";
import { getBillingPanel } from "@/lib/billing/summary";
import { isSheetConverted } from "@/lib/bring-in/state";
import { getIntakePanel } from "@/lib/intake/panel";
import { COACH_TIMEZONE, getNow, isDemo } from "@/lib/demo";
import { needsYou } from "@/lib/dashboard/needs-you";
import { countOnboarding, listClients } from "@/lib/dashboard/queries";
import { filterClients } from "@/lib/dashboard/search";
import { selectClient } from "@/lib/dashboard/selection";
import { STAGE_LABELS, type Stage } from "@/lib/clients/stage-labels";
import ClientDetail from "./ClientDetail";
import ClientList from "./ClientList";
import SweepLeftoversForm from "./SweepLeftoversForm";

const WORDS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"];

export default async function Dashboard({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await connection();
  // The /app layout renders in parallel with this page, so the page checks access itself before any data.
  await requireCoach();
  const sp = await searchParams;
  const now = getNow();
  const db = await getDb();
  const all = await listClients(db, now);
  const onboarding = await countOnboarding(db);
  const q = typeof sp.q === "string" ? sp.q.slice(0, 80) : "";
  const clients = filterClients(all, q);

  const wanted = typeof sp.client === "string" ? sp.client : null;
  const { detail, selectedId, offListStage } = await selectClient(db, clients, wanted, now);
  const billing = detail ? await getBillingPanel(db, detail.id, now) : null;
  const intake = detail ? await getIntakePanel(db, detail.id, now) : null;
  // Bring in sheet is offered for a linked sheet until it is converted (a client with no sheet gets Make draft instead),
  // and not in the demo, which has no Google behind it.
  const bringIn = detail && detail.sheetFileId !== null && !isDemo() ? !(await isSheetConverted(db, detail.id)) : false;

  const notice = sp.notice === "checkin-removed" ? "Check-in removed. What it held is in the holding tray." : null;
  // After "Delete this person": the link carries only the sheet's file id and a count of files left, never a name.
  const deleted = sp.notice === "person-deleted";
  const sheet = typeof sp.sheet === "string" && /^[A-Za-z0-9_-]{10,200}$/.test(sp.sheet) ? sp.sheet : null;
  const left = typeof sp.left === "string" && /^[1-9]\d{0,5}$/.test(sp.left) ? Number(sp.left) : 0;

  const needs = all.filter(needsYou).length;
  const day = new Intl.DateTimeFormat("en-US", {
    timeZone: COACH_TIMEZONE,
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(now);

  return (
    <div className="dash-shell">
      <aside className="dash-side">
        <div className="dash-display text-[30px] leading-[1.1]">{day}</div>
        <p className="dash-muted m-0 mb-[18px] mt-1.5">
          {needs === 0
            ? "Nobody needs you right now."
            : `${needs <= 10 ? WORDS[needs] : needs} ${needs === 1 ? "client needs" : "clients need"} you.`}
        </p>
        {onboarding > 0 ? (
          <p className="dash-muted m-0 mb-3 text-[13px]">
            {onboarding} onboarding.{" "}
            <Link href="/app/pipeline" className="underline underline-offset-4">
              Pipeline
            </Link>
          </p>
        ) : null}
        <ClientList clients={clients} selectedId={selectedId} q={q} onboarding={onboarding} />
      </aside>
      <section className="dash-main">
        {notice ? (
          <p role="status" className="dash-muted m-0 mb-4">
            {notice}
          </p>
        ) : null}
        {deleted ? (
          <div role="status" className="dash-panel mb-4 flex flex-col gap-2 p-5">
            <p className="m-0 font-semibold">Person deleted.</p>
            <p className="dash-muted m-0">Left to do by hand:</p>
            <ul className="dash-muted m-0 flex flex-col gap-1 pl-5">
              <li>
                {sheet ? (
                  <>
                    Trash their workbook in Google Drive.{" "}
                    <a className="underline underline-offset-4" href={`https://docs.google.com/spreadsheets/d/${sheet}`} target="_blank" rel="noreferrer">
                      Open the workbook
                    </a>
                  </>
                ) : (
                  "Trash their workbook in Google Drive, if they had one."
                )}
              </li>
              <li>Delete the WhatsApp chat with them.</li>
              <li>Remove any of their chat exports still waiting in the inbox folder in Google Drive.</li>
            </ul>
            <p className="dash-muted m-0 text-[13px]">
              Drive empties its trash after 30 days. Chat exports in the Done folder are trashed after 7 days.
            </p>
            {left > 0 ? (
              <SweepLeftoversForm left={left} />
            ) : null}
          </div>
        ) : null}
        {detail && offListStage ? (
          <p role="status" className="dash-muted m-0 mb-4">
            Stage: {STAGE_LABELS[offListStage as Stage] ?? "Applied"}, not on the check-in list.{" "}
            <Link href="/app/pipeline" className="underline underline-offset-4">
              Pipeline
            </Link>
          </p>
        ) : null}
        {detail ? (
          <ClientDetail detail={detail} now={now} billing={billing} intake={intake} bringIn={bringIn} />
        ) : (
          <p className="dash-muted m-0">
            {all.length === 0
              ? onboarding > 0
                ? "No active clients yet."
                : "No clients yet."
              : q
                ? "No client matches that search."
                : "No client selected."}
          </p>
        )}
      </section>
    </div>
  );
}
