import Link from "next/link";
import { Suspense } from "react";
import { connection } from "next/server";
import ConvertForm from "@/components/dashboard/pipeline/ConvertForm";
import DeleteApplicationForm from "@/components/dashboard/pipeline/DeleteApplicationForm";
import MarkPaymentsSeen from "@/components/dashboard/pipeline/MarkPaymentsSeen";
import NoteForm from "@/components/dashboard/pipeline/NoteForm";
import { getDb } from "@/db/client";
import { type ApplicationRow, listPipeline, type PipelineClient } from "@/lib/applications/store";
import { requireCoach } from "@/lib/auth";
import { STAGE_LABELS, type Stage } from "@/lib/clients/stage-labels";
import { COACH_TIMEZONE, getNow } from "@/lib/demo";
import { clientsDueForDeletion, type DueForDeletion, purgeOnPipelineLoad } from "@/lib/people/purge";
import { reopenClientAction, setApplicationStatusAction } from "../actions";

const SECTIONS: Stage[] = ["approved", "paid", "plan_in_progress", "active", "lapsed"];

const when = new Intl.DateTimeFormat("en-US", {
  timeZone: COACH_TIMEZONE,
  weekday: "short",
  day: "numeric",
  month: "short",
  hour: "numeric",
  minute: "2-digit",
});

const fmtDate = (d: string) =>
  new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" }).format(new Date(`${d}T00:00:00Z`));

const PLAN_LABELS = { monthly: "Monthly", upfront: "Paid upfront" } as const;

function StatusButton({ id, status, label }: { id: string; status: string; label: string }) {
  return (
    <form action={setApplicationStatusAction}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="status" value={status} />
      <button type="submit" className="dash-btn dash-btn-ghost">
        {label}
      </button>
    </form>
  );
}

function ApplicationCard({ a }: { a: ApplicationRow }) {
  return (
    <article className="dash-panel flex flex-col gap-3 p-5">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <h3 className="dash-display m-0 text-[22px]">{a.name}</h3>
        <span className="dash-muted">{when.format(a.createdAt)}</span>
        {a.status === "new" ? <span className="dash-badge">New</span> : null}
      </div>
      <p className="dash-muted m-0 break-words">
        {a.email}
        {a.phone ? ` · ${a.phone}` : ""} · {a.timezone} · trains {a.trainingDays} {a.trainingDays === 1 ? "day" : "days"} a week
      </p>
      <div>
        <div className="dash-muted text-[13px]">Working toward</div>
        <p className="m-0 whitespace-pre-wrap">{a.goal}</p>
      </div>
      <div>
        <div className="dash-muted text-[13px]">Training so far</div>
        <p className="m-0 whitespace-pre-wrap">{a.experience}</p>
      </div>
      {a.notes ? (
        <div>
          <div className="dash-muted text-[13px]">Anything else</div>
          <p className="m-0 whitespace-pre-wrap">{a.notes}</p>
        </div>
      ) : null}
      <NoteForm id={a.id} current={a.coachNote} />
      <ConvertForm id={a.id} />
      <div className="flex flex-wrap gap-3">
        {a.status === "new" ? <StatusButton id={a.id} status="reviewed" label="Mark reviewed" /> : null}
        <StatusButton id={a.id} status="declined" label="Decline" />
        <StatusButton id={a.id} status="archived" label="Archive" />
      </div>
      {a.clientId ? null : <DeleteApplicationForm id={a.id} name={a.name} />}
    </article>
  );
}

function ClientRows({ rows }: { rows: PipelineClient[] }) {
  return (
    <ul className="m-0 flex list-none flex-col gap-2 p-0">
      {rows.map((c) => (
        <li key={c.id} className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <Link href={`/app?client=${c.id}`} className="underline underline-offset-4">
            {c.name}
          </Link>
          <span className="dash-muted text-[13px]">{c.startDate ? `Starts ${fmtDate(c.startDate)}` : "No start date"}</span>
          {c.status === "paid" && (c.plan || c.paidThrough) ? (
            <span className="dash-muted text-[13px]">
              {[c.plan ? PLAN_LABELS[c.plan] : null, c.paidThrough ? `paid through ${fmtDate(c.paidThrough)}` : null].filter(Boolean).join(", ")}
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function DueForDeletionSection({ rows }: { rows: DueForDeletion[] }) {
  return (
    <section className="dash-panel flex flex-col gap-3 p-5">
      <h2 className="m-0 text-[18px] font-semibold">Due for deletion ({rows.length})</h2>
      <p className="dash-muted m-0">
        These clients ended coaching or never started over 12 months ago, or have had no activity (a payment, check-in, paid-up date or stage
        change) for over 12 months. The privacy policy promises their data is deleted 12 months after coaching ends. Open each one and use Delete this person at the bottom of their Check-in settings.
      </p>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {rows.map((c) => (
          <li key={c.id} className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
            <Link href={`/app/clients/${c.id}/checkins/settings#delete`} className="underline underline-offset-4">
              {c.name}
            </Link>
            <span className="dash-muted text-[13px]">
              {c.kind === "ended"
                ? `Coaching ended ${fmtDate(c.date)}`
                : c.kind === "never_started"
                  ? `Never started coaching, added ${fmtDate(c.date)}`
                  : `No activity since ${fmtDate(c.date)}; check coaching has ended`}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

async function Pipeline() {
  await connection();
  await requireCoach();
  const db = await getDb();
  const now = getNow();
  // Before the list is read, so purged applications do not show. Never in the demo; a failure is logged, not shown.
  await purgeOnPipelineLoad(db, now);
  const { applied, closedApplications, clients, paymentsRecordedUpTo } = await listPipeline(db, now);
  const due = await clientsDueForDeletion(db, now);
  const archivedClients = clients.filter((c) => c.status === "archived");
  // Clients left at the column default; none are made that way today, but they must not vanish.
  const appliedClients = clients.filter((c) => c.status === "applied");
  const closedCount = closedApplications.length + archivedClients.length;

  return (
    <>
      {paymentsRecordedUpTo ? <MarkPaymentsSeen recordedUpTo={paymentsRecordedUpTo.toISOString()} /> : null}
      {due.length > 0 ? <DueForDeletionSection rows={due} /> : null}
      <section className="flex flex-col gap-4">
        <h2 className="m-0 text-[18px] font-semibold">Applied ({applied.length + appliedClients.length})</h2>
        {applied.length === 0 ? (
          <p className="dash-muted m-0">No applications waiting.</p>
        ) : (
          <div className="flex flex-col gap-5">
            {applied.map((a) => (
              <ApplicationCard key={a.id} a={a} />
            ))}
          </div>
        )}
        {appliedClients.length > 0 ? <ClientRows rows={appliedClients} /> : null}
      </section>

      {SECTIONS.map((stage) => {
        const rows = clients.filter((c) => c.status === stage);
        return (
          <section key={stage} className="flex flex-col gap-3">
            <hr className="dash-hr" />
            <h2 className="m-0 text-[18px] font-semibold">
              {STAGE_LABELS[stage]} ({rows.length})
            </h2>
            {rows.length === 0 ? <p className="dash-muted m-0 text-[13px]">Nobody here.</p> : <ClientRows rows={rows} />}
          </section>
        );
      })}

      <hr className="dash-hr" />
      <details>
        <summary className="cursor-pointer text-[18px] font-semibold">Closed ({closedCount})</summary>
        <div className="mt-3 flex flex-col gap-3">
          {closedCount === 0 ? <p className="dash-muted m-0 text-[13px]">Nothing closed.</p> : null}
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {closedApplications.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <span>{a.name}</span>
                <span className="dash-muted text-[13px]">
                  Application {a.status === "declined" ? "declined" : "archived"} · {when.format(a.createdAt)}
                </span>
                <StatusButton id={a.id} status="reviewed" label="Reopen" />
                {a.clientId ? null : (
                  <div className="basis-full">
                    <DeleteApplicationForm id={a.id} name={a.name} />
                  </div>
                )}
              </li>
            ))}
            {archivedClients.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <Link href={`/app?client=${c.id}`} className="underline underline-offset-4">
                  {c.name}
                </Link>
                <span className="dash-muted text-[13px]">Client archived</span>
                <form action={reopenClientAction}>
                  <input type="hidden" name="clientId" value={c.id} />
                  <button type="submit" className="dash-btn dash-btn-ghost">
                    Reopen
                  </button>
                </form>
              </li>
            ))}
          </ul>
        </div>
      </details>
    </>
  );
}

export default function Page() {
  return (
    <div className="dash-shell">
      <section className="dash-main">
        <Link href="/app" className="dash-muted">
          Back to clients
        </Link>
        <h1 className="dash-display m-0 text-[34px] leading-[1.05]">Pipeline</h1>
        <p className="dash-muted m-0">Nothing here is sent to applicants or clients. Reply to them yourself.</p>
        <Suspense fallback={<p className="dash-muted m-0">Loading</p>}>
          <Pipeline />
        </Suspense>
      </section>
    </div>
  );
}
