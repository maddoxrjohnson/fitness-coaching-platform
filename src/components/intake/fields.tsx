import { MONTHS } from "@/lib/intake/dates";
import { DATE_PARTS, datePartNames, type DatePart, LONG_MAX, MAX_AGE_YEARS, type Option, type Question, SHORT_MAX } from "@/lib/intake/questions";
import type { IntakeErrors } from "@/lib/intake/validate";
import type { Values } from "./draft";

// What the pages of the intake form show: a question's field, and the waiver's two. Their state is the form's (IntakeForm).

const hintClass = "text-[length:var(--text-caption)] font-medium text-[var(--color-text-muted)]";
const labelClass = "text-[length:var(--text-body-sm)] font-medium";
const tick = "h-5 w-5 flex-none [accent-color:var(--color-primary)]";

const DATE_PART_LABEL: Record<DatePart, string> = { month: "Month", day: "Day", year: "Year" };
/** Short names ("Sep"): a full "September" does not fit beside the day and year on a 320 px phone. */
const MONTH_OPTIONS: Option[] = MONTHS.map((name, i) => ({ value: String(i + 1), label: name.slice(0, 3) }));
const DAY_OPTIONS: Option[] = Array.from({ length: 31 }, (_, i) => ({ value: String(i + 1), label: String(i + 1) }));

/** What a question's field says under its label: its own hint, and the limit of a long answer, which the field cuts off. */
const hintOf = (q: Question) => [q.hint, q.kind === "long" ? `Up to ${LONG_MAX} characters.` : null].filter(Boolean).join(" ");

/** A field's error, under the id its aria-describedby names. */
const FieldError = ({ name, errors }: { name: string; errors: IntakeErrors }) =>
  errors[name] ? (
    <span id={`${name}-err`} className="apply-err">
      {errors[name]}
    </span>
  ) : null;

type QuestionFieldProps = {
  q: Question;
  /** The form's answers, by field name (a date question's are its menus', datePartNames). */
  values: Values;
  errors: IntakeErrors;
  /** The newest year a date question's year menu offers. */
  thisYear: number;
  /** A new answer for one field: `name` is the question's id, or one of a date question's menus. */
  onAnswer: (q: Question, name: string, value: string) => void;
  /** An option of a "multi" question ticked or unticked. */
  onToggle: (q: Question, value: string, on: boolean) => void;
};

/** One question with its label, hint and error. */
export function QuestionField({ q, values, errors, thisYear, onAnswer, onToggle }: QuestionFieldProps) {
  const invalid = errors[q.id] ? true : undefined;
  const hintText = hintOf(q);
  const describedBy = [hintText ? `${q.id}-hint` : null, errors[q.id] ? `${q.id}-err` : null].filter(Boolean).join(" ") || undefined;
  const title = (
    <>
      {q.label}
      {q.required ? null : <span className="font-normal text-[var(--color-text-muted)]"> (optional)</span>}
    </>
  );
  const hint = hintText ? (
    <span id={`${q.id}-hint`} className={hintClass}>
      {hintText}
    </span>
  ) : null;

  if (q.kind === "date") {
    const names = datePartNames(q.id);
    const options: Record<DatePart, Option[]> = {
      month: MONTH_OPTIONS,
      day: DAY_OPTIONS,
      year: Array.from({ length: MAX_AGE_YEARS + 1 }, (_, i) => ({ value: String(thisYear - i), label: String(thisYear - i) })),
    };
    return (
      <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0" aria-describedby={describedBy}>
        <legend className={`${labelClass} mb-1.5 p-0`}>{title}</legend>
        {hint}
        {/* Month widest, for its placeholder; at 320 px each menu just fits its widest text. */}
        <div className="grid max-w-[360px] grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1.15fr)] gap-1">
          {DATE_PARTS.map((p) => (
            <select
              key={p}
              id={names[p]}
              name={names[p]}
              className="apply-input date-menu"
              aria-label={DATE_PART_LABEL[p]}
              autoComplete={`bday-${p}`}
              value={typeof values[names[p]] === "string" ? (values[names[p]] as string) : ""}
              onChange={(e) => onAnswer(q, names[p], e.target.value)}
              required={q.required}
              // The check names the menus at fault (validate.ts), so the focus lands on the first of them.
              aria-invalid={errors[names[p]] ? true : undefined}
            >
              <option value="">{DATE_PART_LABEL[p]}</option>
              {options[p].map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          ))}
        </div>
        <FieldError name={q.id} errors={errors} />
      </fieldset>
    );
  }

  const answer = values[q.id];
  if (!("options" in q)) {
    const common = {
      id: q.id,
      name: q.id,
      className: "apply-input",
      value: typeof answer === "string" ? answer : "",
      onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onAnswer(q, q.id, e.target.value),
      maxLength: q.kind === "long" ? LONG_MAX : SHORT_MAX,
      required: q.required,
      "aria-invalid": invalid,
      "aria-describedby": describedBy,
    };
    return (
      <div className="flex flex-col gap-1.5">
        <label htmlFor={q.id} className={labelClass}>
          {title}
        </label>
        {hint}
        {q.kind === "long" ? <textarea {...common} rows={4} /> : <input {...common} />}
        <FieldError name={q.id} errors={errors} />
      </div>
    );
  }

  return (
    <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0" aria-describedby={describedBy}>
      <legend className={`${labelClass} mb-1.5 p-0`}>{title}</legend>
      {hint}
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        {q.options.map((o) => {
          const id = `${q.id}-${o.value}`;
          return (
            <span key={o.value} className="flex items-center gap-2">
              <input
                id={id}
                type={q.kind === "multi" ? "checkbox" : "radio"}
                name={q.id}
                value={o.value}
                className={tick}
                checked={q.kind === "multi" ? Array.isArray(answer) && answer.includes(o.value) : answer === o.value}
                onChange={(e) => (q.kind === "multi" ? onToggle(q, o.value, e.target.checked) : onAnswer(q, q.id, o.value))}
                aria-invalid={invalid}
                required={q.kind === "choice" && q.required}
              />
              <label htmlFor={id} className="text-[length:var(--text-body-sm)]">
                {o.label}
              </label>
            </span>
          );
        })}
      </div>
      <FieldError name={q.id} errors={errors} />
    </fieldset>
  );
}

type WaiverFieldsProps = {
  /** The exact waiver text being signed. */
  waiver: string;
  agree: boolean;
  signedName: string;
  errors: IntakeErrors;
  onAgree: (on: boolean) => void;
  onSign: (name: string) => void;
};

/** The waiver on the form's last page: its text, the tick and the typed signature. */
export function WaiverFields({ waiver, agree, signedName, errors, onAgree, onSign }: WaiverFieldsProps) {
  return (
    <section className="flex flex-col gap-4" aria-labelledby="waiver-title">
      <h3 id="waiver-title" className="m-0 text-[length:var(--text-body-lg)] font-medium">
        Health waiver
      </h3>
      <p className="m-0 text-[length:var(--text-body-sm)] text-[var(--color-text-muted)]">{waiver}</p>
      <div className="flex flex-col gap-1.5">
        <div className="flex items-start gap-3">
          <input
            id="agree"
            name="agree"
            type="checkbox"
            className={`mt-1 ${tick}`}
            checked={agree}
            onChange={(e) => onAgree(e.target.checked)}
            required
            aria-invalid={errors.agree ? true : undefined}
            aria-describedby={errors.agree ? "agree-err" : undefined}
          />
          <label htmlFor="agree" className="text-[length:var(--text-body-sm)]">
            I have read and agree to this waiver
          </label>
        </div>
        <FieldError name="agree" errors={errors} />
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="signedName" className={labelClass}>
          Type your full name to sign
        </label>
        <input
          id="signedName"
          name="signedName"
          className="apply-input"
          value={signedName}
          onChange={(e) => onSign(e.target.value)}
          autoComplete="name"
          maxLength={80}
          required
          aria-invalid={errors.signedName ? true : undefined}
          aria-describedby={errors.signedName ? "signedName-err" : undefined}
        />
        <FieldError name="signedName" errors={errors} />
      </div>
    </section>
  );
}
