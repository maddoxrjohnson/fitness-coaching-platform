/**
 * The intake form. Version 1: the questions from the coach's "Coaching Inquiry" Google Form, in its order, plus the
 * weekly check-in day (first, so nobody misses it) and lagging muscle groups. Version 2 adds the date of birth. Version 3
 * asks the same in three steps (STEPS), plus whether they want a video call first and, if so, when they are free. Name
 * and email come from checkout. A changed question set becomes a new version (a new order alone does not); each intake
 * keeps the version it was answered under, so old answers still read against their questions. A new version is a new
 * list placed in FORMS and INTAKE_FORM_VERSION moved to it; everything that asks the current form reads QUESTIONS (and
 * STEPS for its pages).
 */

export const INTAKE_FORM_VERSION = 3;

/** Long answers are capped here, short ones at SHORT_MAX. */
export const LONG_MAX = 2000;
export const SHORT_MAX = 40;

export type Option = { value: string; label: string };

type Base = {
  id: string;
  label: string;
  hint?: string;
  required: boolean;
  /**
   * Asked only when the question `id` (an earlier one) was answered `value`: otherwise not shown, not checked and not
   * stored. When asked, `required` applies.
   */
  showIf?: { id: string; value: string };
};

export type Question =
  | (Base & { kind: "long" | "short" })
  /** One of `options` (radio buttons). */
  | (Base & { kind: "choice"; options: Option[] })
  /** Any of `options` (checkboxes). */
  | (Base & { kind: "multi"; options: Option[] })
  /**
   * A calendar date, picked in three menus (month, day, year) sent as the fields datePartNames gives, and stored as an
   * ISO date (YYYY-MM-DD). The year menu runs from this year back MAX_AGE_YEARS.
   */
  | (Base & { kind: "date" });

/** Monday first, as people read a week; the values are 0 = Sunday ... 6 = Saturday, as in checkin_schedules. */
const WEEKDAYS: Option[] = [
  { value: "1", label: "Monday" },
  { value: "2", label: "Tuesday" },
  { value: "3", label: "Wednesday" },
  { value: "4", label: "Thursday" },
  { value: "5", label: "Friday" },
  { value: "6", label: "Saturday" },
  { value: "0", label: "Sunday" },
];

const numbers = (from: number, to: number): Option[] =>
  Array.from({ length: to - from + 1 }, (_, i) => ({ value: String(from + i), label: String(from + i) }));

/** The id of the check-in day question, whose answer also seeds the check-in schedule. */
export const CHECKIN_DAY = "checkinDay";

/** The id of the date of birth question, whose answer can fill in an empty date of birth in the client's plan. */
export const BIRTH_DATE = "birthDate";

/** How far back the year menu of a date question goes. */
export const MAX_AGE_YEARS = 100;

export const DATE_PARTS = ["month", "day", "year"] as const;
export type DatePart = (typeof DATE_PARTS)[number];

/** The form field names of a date question's three menus, by part. */
export const datePartNames = (id: string): Record<DatePart, string> => ({ month: `${id}-month`, day: `${id}-day`, year: `${id}-year` });

/** The form field names a question's answer is sent under: a date question's three menus, any other question's id. */
export const fieldNames = (q: Question): string[] => (q.kind === "date" ? Object.values(datePartNames(q.id)) : [q.id]);

export const QUESTIONS_V1: readonly Question[] = [
  { id: CHECKIN_DAY, kind: "choice", label: "Preferred weekly check-in day", options: WEEKDAYS, required: true },
  { id: "about", kind: "long", label: "About yourself, your training history and your current schedule", required: false },
  { id: "goal", kind: "long", label: "Your current goal in the gym", hint: "For example muscle gain or fat loss.", required: true },
  { id: "meals", kind: "choice", label: "Meals per day you prefer", hint: "I'd recommend 4-5.", options: numbers(1, 6), required: false },
  {
    id: "protein",
    kind: "long",
    label: "Your top five protein sources, ranked",
    hint: "For example chicken, beef, turkey, egg whites, whey, fish. Include any I left out.",
    required: false,
  },
  {
    id: "carbs",
    kind: "long",
    label: "Your top five carb sources, ranked",
    hint: "For example rice, potatoes, sweet potatoes, oats, cream of rice, bread, cereal.",
    required: false,
  },
  {
    id: "fats",
    kind: "long",
    label: "Your top five fat sources, ranked",
    hint: "For example avocado, nut butters, cheeses, olive oil, coconut oil, whole eggs, dark chocolate.",
    required: false,
  },
  { id: "fruits", kind: "long", label: "Your top five fruits, ranked", required: false },
  { id: "liftDays", kind: "choice", label: "Days per week you want to lift", options: numbers(3, 6), required: false },
  { id: "restDays", kind: "multi", label: "Days of the week you do not want to work out", options: WEEKDAYS, required: false },
  { id: "lagging", kind: "long", label: "Lagging muscle groups to prioritize", required: false },
  { id: "height", kind: "short", label: "Height", required: true },
  { id: "weight", kind: "short", label: "Current weight", hint: "Any units, for example 185 lb.", required: true },
  {
    id: "health",
    kind: "long",
    label: "Food allergies, pre-existing conditions or anything else I should know",
    hint: "\"None\" is fine.",
    required: true,
  },
  { id: "questions", kind: "long", label: "Any questions about the process?", required: false },
];

/** Version 2: version 1 with the date of birth, just before the height. */
export const QUESTIONS_V2: readonly Question[] = QUESTIONS_V1.flatMap((q) =>
  q.id === "height" ? [{ id: BIRTH_DATE, kind: "date", label: "Date of birth", required: true } as const, q] : [q],
);

/** The id of the video call question; "yes" asks for a call before the plan starts, with the times in CALL_TIMES. */
export const CALL = "call";
const CALL_TIMES = "callTimes";

const v2 = (id: string): Question => QUESTIONS_V2.find((q) => q.id === id)!;

/** A page of the form: its title and its questions' ids, in order. The waiver follows the last page's questions. */
type Step = { title: string; ids: readonly string[] };

const STEPS_V3: readonly Step[] = [
  { title: "About you", ids: [CHECKIN_DAY, BIRTH_DATE, "height", "weight", "goal", "about"] },
  { title: "Food and training", ids: ["meals", "protein", "carbs", "fats", "fruits", "liftDays", "restDays", "lagging", "health"] },
  { title: "Wrapping up", ids: [CALL, CALL_TIMES, "questions"] },
];

const CALL_QUESTIONS: Record<string, Question> = {
  [CALL]: {
    id: CALL,
    kind: "choice",
    label: "Would you like a video call with me before your plan starts?",
    options: [
      { value: "yes", label: "Yes" },
      { value: "no", label: "No" },
    ],
    required: true,
  },
  [CALL_TIMES]: {
    id: CALL_TIMES,
    kind: "long",
    label: "When are you free for a call?",
    hint: "Days and times that suit you, with your time zone.",
    required: true,
    showIf: { id: CALL, value: "yes" },
  },
};

/** Version 3: version 2's questions in the order of its three steps, with the video call and when they are free. */
export const QUESTIONS_V3: readonly Question[] = STEPS_V3.flatMap((s) => s.ids.map((id) => CALL_QUESTIONS[id] ?? v2(id)));

const FORMS: Record<number, readonly Question[]> = { 1: QUESTIONS_V1, 2: QUESTIONS_V2, 3: QUESTIONS_V3 };

/** The questions for a form version, or null for a version this code does not know. */
export function questionsFor(version: number): readonly Question[] | null {
  return Object.hasOwn(FORMS, version) ? FORMS[version] : null;
}

/** The form asked now, version INTAKE_FORM_VERSION. */
export const QUESTIONS: readonly Question[] = FORMS[INTAKE_FORM_VERSION];

/** The pages of the form asked now. */
export const STEPS: readonly Step[] = STEPS_V3;

/** Whether a question is asked, given the answers so far (by question id): always, unless its showIf answer differs. */
export const isAsked = (q: Question, answers: Record<string, unknown>): boolean => !q.showIf || answers[q.showIf.id] === q.showIf.value;

/** The waiver's fields, on the last step. */
const WAIVER_FIELDS = ["agree", "signedName"] as const;

/**
 * The index in STEPS of the page a form field is on: a question's id, one of a date question's menus (datePartNames) or a
 * waiver field (the last page). -1 for any other name.
 */
export function stepOfField(name: string): number {
  if ((WAIVER_FIELDS as readonly string[]).includes(name)) return STEPS.length - 1;
  const q = QUESTIONS.find((x) => x.id === name || fieldNames(x).includes(name));
  return q ? STEPS.findIndex((s) => s.ids.includes(q.id)) : -1;
}
