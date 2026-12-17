import type { FieldView, MessageView } from "@/lib/checkins/checkin-view";
import type { FieldFlag } from "@/lib/checkins/questionnaire";
import { timeNote } from "./CheckinPhotos";
import CorrectionField from "./CorrectionField";
import ReturnToTray from "./ReturnToTray";

/** The problem's word, lower case: the badge reads "Check: <word>" and the imported-answer note "(<word>)". */
const FLAG_WORDS: Record<FieldFlag, string> = { missing: "missing", repeated: "repeated", empty: "empty", invalid: "invalid" };

function flagNote(f: FieldView): string {
  if (f.flag === "missing") return "This question was not found in the message.";
  if (f.flag === "repeated") return "This question appears more than once in the message.";
  if (f.flag === "empty") return "The client left this blank.";
  return f.type === "scale" ? "This answer could not be read as a point on the scale." : "This answer could not be read as a number.";
}

/** The guide's flagged-field pill: not a status, but drawn like the status badges, with a pennant. */
export function FlagBadge({ flag }: { flag: FieldFlag }) {
  return (
    <span className="status-badge" style={{ color: "var(--color-flag)", background: "var(--color-flag-bg)" }}>
      <svg viewBox="0 0 16 16" aria-hidden="true" fill="currentColor">
        <path d="M4 14V2.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        <path d="M4.8 2.8h8l-2.4 3 2.4 3h-8z" />
      </svg>
      {`Check: ${FLAG_WORDS[flag]}`}
    </span>
  );
}

function Field({ clientId, messageId, field: f }: { clientId: string; messageId: string; field: FieldView }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 font-semibold [overflow-wrap:anywhere]">{f.question}</span>
        {f.coach ? <span className="dash-badge">Coach&apos;s answer</span> : f.flag ? <FlagBadge flag={f.flag} /> : null}
      </div>
      {f.coach ? (
        <>
          <div className="whitespace-pre-wrap [overflow-wrap:anywhere]">{f.coach.raw}</div>
          <div className="dash-muted text-[13px] whitespace-pre-wrap [overflow-wrap:anywhere]">
            Imported answer: {f.raw || "none"}
            {f.flag ? ` (${FLAG_WORDS[f.flag]})` : ""}
          </div>
        </>
      ) : (
        <>
          {f.raw ? <div className="whitespace-pre-wrap [overflow-wrap:anywhere]">{f.raw}</div> : null}
          {f.flag ? <div className="dash-muted text-[13px]">{flagNote(f)}</div> : null}
          {!f.raw && !f.flag ? <div className="dash-muted text-[13px]">No answer.</div> : null}
        </>
      )}
      <CorrectionField key={`${messageId}-${f.key}`} clientId={clientId} messageId={messageId} fieldKey={f.key} question={f.question} current={f.coach?.raw ?? ""} />
    </div>
  );
}

/** A message exactly as sent. Never interpreted; React escapes it and the whitespace is kept. */
export function Original({ text, edited }: { text: string; edited: boolean }) {
  return (
    <div className="min-w-0 flex-[1_1_280px]">
      <h3 className="m-0 mb-2 text-[14px] font-semibold">Message as sent{edited ? " (edited by the client)" : ""}</h3>
      <div className="dash-meal whitespace-pre-wrap [overflow-wrap:anywhere]">{text || "No message text."}</div>
    </div>
  );
}

/** One questionnaire: a field per question in template order, beside the original message. */
export default function QuestionnaireMessage({ clientId, message, sent, removesCheckin }: { clientId: string; message: MessageView; sent: string; removesCheckin: boolean }) {
  const note = timeNote(message.timeFlag);
  return (
    <div className="flex flex-col gap-3">
      <p className="dash-muted m-0 text-[13px]">
        Sent {sent}.{note ? ` ${note}` : ""}
      </p>
      <ReturnToTray clientId={clientId} messageId={message.id} what={`the questionnaire sent ${sent}`} removesCheckin={removesCheckin} />
      <div className="flex flex-wrap items-start gap-7">
        {message.fields.length > 0 ? (
          <div className="flex min-w-0 flex-[1_1_320px] flex-col gap-5">
            {message.fields.map((f) => (
              <Field key={f.key} clientId={clientId} messageId={message.id} field={f} />
            ))}
          </div>
        ) : null}
        <Original text={message.text} edited={message.edited} />
      </div>
    </div>
  );
}
