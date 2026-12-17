import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import ContactForm from "@/components/dashboard/checkins/ContactForm";
import DeletePersonForm from "@/components/dashboard/checkins/DeletePersonForm";
import LinkSheetForm from "@/components/dashboard/checkins/LinkSheetForm";
import ScheduleForm from "@/components/dashboard/checkins/ScheduleForm";
import ShowDateForm from "@/components/dashboard/checkins/ShowDateForm";
import StageForm from "@/components/dashboard/checkins/StageForm";
import TemplateChoiceForm from "@/components/dashboard/checkins/TemplateChoiceForm";
import NoteForm from "@/components/dashboard/pipeline/NoteForm";
import WhatsappNameForm from "@/components/dashboard/checkins/WhatsappNameForm";
import { getDb } from "@/db/client";
import { listClientApplications } from "@/lib/applications/store";
import { requireCoach } from "@/lib/auth";
import { isSheetConverted } from "@/lib/bring-in/state";
import { getClientTemplate, listTemplates } from "@/lib/checkins/questionnaire-store";
import { localDate, sheetWeeksDiffer } from "@/lib/checkins/schedule";
import { describeRule } from "@/lib/checkins/schedule-labels";
import { getWhatsappName } from "@/lib/checkins/whatsapp-name";
import { getClientStage } from "@/lib/clients/stage";
import { getClientDetail } from "@/lib/dashboard/queries";
import { COACH_TIMEZONE, getNow, isDemo } from "@/lib/demo";
import { deletionPreview } from "@/lib/people/delete";

const DEFAULT_RULE = { days: [1], mainWeekday: 1, perDay: 1, photoGapMinutes: 180, deadlineHour: 12 };

const fmtDate = (d: string) =>
  new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric", year: "numeric" }).format(
    new Date(`${d}T00:00:00Z`),
  );

const appliedOn = new Intl.DateTimeFormat("en-US", { timeZone: COACH_TIMEZONE, day: "numeric", month: "short", year: "numeric" });

function tzName(tz: string, at: Date): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "long" }).formatToParts(at).find((p) => p.type === "timeZoneName")?.value ?? tz;
}

async function Settings({ params }: { params: Promise<{ id: string }> }) {
  await connection();
  // The /app layout renders in parallel with this page, so the page checks access itself before any data.
  await requireCoach();
  const { id } = await params;
  const db = await getDb();
  const now = getNow();
  const detail = await getClientDetail(db, id, now);
  if (!detail) notFound();
  const whatsappName = await getWhatsappName(db, id);
  const templates = await listTemplates(db);
  const template = await getClientTemplate(db, id);
  const stage = (await getClientStage(db, id)) ?? "active";
  const applications = await listClientApplications(db, id);
  const deletion = await deletionPreview(db, id, now);
  // Bring in sheet is offered until the sheet is converted (not in the demo, which has no Google behind it).
  const bringIn = !isDemo() && !(await isSheetConverted(db, id));

  const today = localDate(now, detail.timezone);
  // Matches the engine's ruleOn: the first rule also covers the days before it starts (so a first export can backfill),
  // so with every rule in the future, today is judged by the first one.
  const rules = detail.schedule.rules;
  const started = [...rules].reverse().find((r) => r.effectiveFrom <= today) ?? null;
  const inForce = started ?? rules[0] ?? null;
  const upcoming = rules.filter((r) => r.effectiveFrom > today && r !== inForce);
  const zoneName = tzName(detail.timezone, now);

  return (
    <div className="dash-shell">
      <section className="dash-main" style={{ flexBasis: 720 }}>
        <div>
          <Link href={`/app?client=${detail.id}`} className="dash-muted text-[13px] underline underline-offset-4">
            Back to {detail.name}
          </Link>
          <h1 className="dash-display m-0 mt-2 text-[34px] leading-[1.05]">Check-in settings for {detail.name}</h1>
          <p className="dash-muted m-0 mt-1.5">Times are in {zoneName}.</p>
        </div>

        <StageForm clientId={detail.id} current={stage} />

        {applications.map((a) => (
          <section key={a.id} className="dash-panel flex flex-col gap-3 p-5">
            <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
              <h2 className="m-0 text-[14px] font-semibold">Application</h2>
              <span className="dash-muted text-[13px]">{appliedOn.format(a.createdAt)}</span>
            </div>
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
          </section>
        ))}

        <hr className="dash-hr" />

        <WhatsappNameForm clientId={detail.id} current={whatsappName} />

        <hr className="dash-hr" />

        <ContactForm clientId={detail.id} current={{ name: detail.name, email: detail.email, phone: detail.phone }} />

        <hr className="dash-hr" />

        <ShowDateForm clientId={detail.id} current={detail.showDate} />

        <hr className="dash-hr" />

        <div className="flex flex-col gap-3">
          <h2 className="m-0 text-[14px] font-semibold">Schedule</h2>
          <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[14px]">
            <li>
              {inForce && started ? (
                <>
                  <span className="dash-muted">In force now (since {fmtDate(inForce.effectiveFrom)}):</span> {describeRule(inForce)}
                </>
              ) : inForce ? (
                <>
                  <span className="dash-muted">
                    Starts {fmtDate(inForce.effectiveFrom)} and also covers the days before it (earlier check-ins are judged by it, and the
                    sheet shows its main day):
                  </span>{" "}
                  {describeRule(inForce)}
                </>
              ) : (
                <span className="dash-muted">No schedule is in force yet.</span>
              )}
            </li>
            {upcoming.map((r) => (
              <li key={r.effectiveFrom}>
                <span className="dash-muted">From {fmtDate(r.effectiveFrom)}:</span> {describeRule(r)}
              </li>
            ))}
          </ul>
          <p className="dash-muted m-0 max-w-[60ch] text-[13px]">
            Saving adds a schedule from the chosen day, replacing one that starts that day.
          </p>
          {detail.sheetFileId && sheetWeeksDiffer(detail.startDate, inForce) ? (
            <p className="dash-muted m-0 max-w-[60ch] text-[13px]">
              The sheet&apos;s weekly averages run from the client&apos;s start date, so they won&apos;t match the app&apos;s weeks.
            </p>
          ) : null}
          <ScheduleForm clientId={detail.id} initial={inForce ?? upcoming[0] ?? DEFAULT_RULE} today={today} zoneName={zoneName} />
        </div>

        <hr className="dash-hr" />

        <TemplateChoiceForm clientId={detail.id} templates={templates} current={template?.templateId ?? null} />

        <hr className="dash-hr" />

        <LinkSheetForm clientId={detail.id} sheetFileId={detail.sheetFileId} />
        {bringIn ? (
          <p className="m-0 max-w-[60ch] text-[14px]">
            <Link className="underline underline-offset-4" href={`/app/clients/${detail.id}/bring-in`}>
              Bring in sheet
            </Link>
            <span className="dash-muted">: read the plan and history from a sheet made before the app, then convert it, step by step.</span>
          </p>
        ) : null}

        {deletion.ok ? (
          <>
            <hr className="dash-hr" />
            <DeletePersonForm clientId={detail.id} name={deletion.name} counts={deletion.counts} sheetFileId={deletion.sheetFileId} refusals={deletion.refusals} />
          </>
        ) : null}
      </section>
    </div>
  );
}

export default function Page(props: { params: Promise<{ id: string }> }) {
  return (
    <Suspense
      fallback={
        <div className="dash-shell">
          <p className="dash-muted">Loading check-in settings</p>
        </div>
      }
    >
      <Settings params={props.params} />
    </Suspense>
  );
}
