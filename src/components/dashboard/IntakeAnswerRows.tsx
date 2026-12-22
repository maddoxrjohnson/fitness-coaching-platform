import type { CheckoutIntake } from "@/lib/intake/panel";
import CallBadge from "./CallBadge";
import Under18Badge from "./Under18Badge";

/** An intake's answers, for inside a dl: on the client's Intake panel, and on a waitlist entry of the Questions page. */
export default function IntakeAnswerRows({ answers }: { answers: CheckoutIntake["answers"] }) {
  return answers.map((a) => (
    <div key={a.id}>
      <dt className="dash-muted text-[13px]">{a.label}</dt>
      <dd className={a.answer === null ? "dash-muted m-0" : "m-0 whitespace-pre-wrap break-words"}>
        {a.answer ?? "Not answered"}
        {a.under18 ? <Under18Badge /> : null}
        {a.callAsked ? <CallBadge /> : null}
      </dd>
    </div>
  ));
}
