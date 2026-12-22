import { WEEKDAY_NAMES } from "@/lib/checkins/schedule-labels";
import type { IntakePanel as Panel } from "@/lib/intake/panel";
import CallBadge from "./CallBadge";
import { coachDate } from "./coach-time";
import IntakeActions from "./IntakeActions";
import IntakeAnswerRows from "./IntakeAnswerRows";

/** The intake form a payer sent after paying, their signed waiver, and the coach's Mark read and New intake link. */
export default function IntakePanel({ clientId, panel }: { clientId: string; panel: Panel }) {
  const { intake, currentWeekday } = panel;
  return (
    <section id="intake" className="dash-panel flex flex-col gap-3 p-5">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="intake-heading" tabIndex={-1} className="m-0 text-[14px] font-semibold">
          Intake
        </h2>
        {intake?.unseen ? <span className="dash-badge">New</span> : null}
        {/* A call to arrange before the plan starts: in the header, so it is seen without reading the answers. */}
        {intake?.answers.some((a) => a.callAsked) ? <CallBadge className="" /> : null}
      </div>
      {intake ? (
        <>
          <p className="dash-muted m-0 text-[13px]">Sent {coachDate(intake.submittedAt)}.</p>
          <dl className="m-0 flex flex-col gap-2 text-[14px]">
            <IntakeAnswerRows answers={intake.answers} />
          </dl>
          <p className="m-0 text-[14px]">
            {currentWeekday === null ? "No check-in schedule set" : `Main check-in day ${WEEKDAY_NAMES[currentWeekday]}`}.{" "}
            <span className={currentWeekday !== null && currentWeekday !== intake.askedWeekday ? "font-semibold" : undefined}>
              Asked for {WEEKDAY_NAMES[intake.askedWeekday]}.
            </span>
          </p>
          <div className="flex flex-col gap-1">
            <p className="m-0 text-[14px]">
              Waiver signed by {intake.waiver.signedName}, {coachDate(intake.waiver.signedAt)}, version {intake.waiver.version}.
            </p>
            {intake.waiver.text ? (
              <details className="text-[14px]">
                <summary className="cursor-pointer underline underline-offset-4">Show signed text</summary>
                <p className="dash-muted m-0 mt-2 max-w-[70ch] whitespace-pre-wrap">{intake.waiver.text}</p>
              </details>
            ) : (
              <p className="dash-err m-0 text-[13px]">
                {intake.waiver.problem === "text_mismatch"
                  ? `The text this app holds for version ${intake.waiver.version} is not the text that was signed, so it is not shown.`
                  : `This app does not know waiver version ${intake.waiver.version}, so the signed text cannot be shown.`}
              </p>
            )}
          </div>
        </>
      ) : null}
      {/* With no intake on file there is always a link to make (else the panel is not shown); its note says so. */}
      <IntakeActions
        key={clientId}
        clientId={clientId}
        unreadUpTo={intake?.unseen ? intake.submittedAt.toISOString() : null}
        canMakeLink={panel.canMakeLink}
        hasIntake={intake !== null}
        headingId="intake-heading"
      />
    </section>
  );
}
