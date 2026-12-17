import {
  DEFAULT_DAY_NAMES,
  DIETS,
  EXERCISE_FIELDS,
  MAX_EXERCISES,
  MAX_INTRA_AFTER,
  MAX_KEY_DATES,
  MAX_MEALS,
  MAX_SUPPLEMENTS,
  SLOTS,
  SUPPLEMENT_FIELDS,
  WEEKDAYS,
  type DietKey,
  type DietTargets,
  type DashboardDetails,
  EXPECTATION_COUNT,
  NOTE_LINE_COUNT,
  type Exercise,
  type ExerciseField,
  type KeyDate,
  type Meal,
  type MealNote,
  type Plan,
  type PlanMode,
  type Supplement,
  type StandardTextsContent,
  type SupplementField,
  type Training,
  type Weekday,
} from "./types";

export type ValidationResult =
  | { ok: true; plan: Plan }
  | { ok: false; errors: Record<string, string> };

export type ValidateOptions = {
  /** Lower-cased food names that exist in the food bank. When given, a chosen food must be one of them. */
  knownFoods?: ReadonlySet<string>;
  /** TSP OPTIONS labels keyed by lower-cased label. When given, a chosen added-salt value must be one of them and is stored as the canonical label. */
  knownTsp?: ReadonlyMap<string, string>;
  /** Today as an ISO date. When given, a date of birth after it is refused; without it there is no future check. */
  today?: string;
};

const RANGES: Record<Exclude<keyof DietTargets, "intraOn" | "water">, [number, number, boolean]> = {
  meals: [1, MAX_MEALS, true],
  protein: [0, 1000, false],
  carbs: [0, 1500, false],
  fat: [0, 600, false],
  fiber: [0, 200, false],
  sodiumMg: [0, 20000, false],
  potassiumMg: [0, 20000, false],
  intraCarbs: [0, 300, false],
};

/** Water is optional and in whatever unit the coach uses (litres, ounces), so only the range is checked. */
export const WATER_MAX = 20000;

const MAX_CARDIO_NOTES = 300;

const CARDIO_RANGES = {
  weeklyMinutes: [0, 1500, true],
  sessionsPerWeek: [0, 14, true],
  minutesPerSession: [0, 240, true],
  stepGoal: [0, 60000, true],
} as const;

/** Longest text per exercise column; the short columns hold things like "2-3" or "8-10". */
export const EXERCISE_MAX: Record<ExerciseField, number> = {
  name: 80,
  warmupSets: 20,
  workingSets: 20,
  repRange: 20,
  rir: 20,
  notes: 300,
};
export const SESSION_MAX = 80;
/** Programme name, phase / block and span. */
export const TRAINING_TOP_MAX = 60;

/** Longest text per supplement column. */
export const SUPPLEMENT_MAX: Record<SupplementField, number> = {
  name: 80,
  dosage: 60,
  timing: 60,
  withFood: 60,
  notes: 300,
  link: 500,
};

/** Longest food sensitivities text, and longest note per meal, on the day tabs. */
export const SENSITIVITIES_MAX = 500;
export const MEAL_NOTES_MAX = 300;
/** Water per meal, in litres. */
export const MEAL_WATER_MAX = 10;

/** Longest division, key-date event and free meal text on the Dashboard. */
export const DIVISION_MAX = 60;
export const KEY_DATE_EVENT_MAX = 60;
export const FREE_MEAL_MAX = 60;
/** The earliest date of birth taken, exclusive (ISO). */
export const DOB_AFTER = "1900-01-01";
/** The range of an end date or key date, inclusive (ISO). */
export const DATE_RANGE = ["1900-01-01", "2100-12-31"] as const;
/** Height in whole feet, and inches with at most one decimal. */
export const HEIGHT_FT_RANGE = [3, 8] as const;
export const HEIGHT_IN_RANGE = [0, 11.9] as const;
/** The previous stage weight in lbs, with at most one decimal. */
export const PREV_STAGE_WEIGHT_RANGE = [50, 600] as const;

/** Longest text per standard-text box: an expectation line, the disclaimer, each Daily Tracker notes box, the day tabs' overview and a note line. */
export const EXPECTATION_MAX = 200;
export const DISCLAIMER_MAX = 1000;
export const TRACKER_NOTES_MAX = 1000;
export const OVERVIEW_MAX = 600;
export const NOTE_LINE_MAX = 150;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
/** Whether `s` is a real calendar date as YYYY-MM-DD (no 2026-02-30). */
const isRealIsoDate = (s: string) => {
  if (!ISO_DATE.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
};

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

function num(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

const asBool = (v: unknown): boolean | null =>
  v === true || v === "true" || v === "on" ? true : v === false || v === "false" ? false : null;

/** Array-like access: forms produce objects keyed "0", "1"; stored plans have real arrays. */
const at = (v: unknown, key: string | number): unknown =>
  Array.isArray(v) ? v[Number(key)] : isObj(v) ? v[String(key)] : undefined;

/**
 * Validates untrusted standard texts (a plan's, without `managed`, or the coach's defaults) into their content, with
 * the errors keyed by `prefix` plus the field path (for example "standardTexts.expectations.2"). A missing box is
 * empty. Line breaks are normalised to "\n" and the text is trimmed; the one-row boxes (expectations, note lines)
 * refuse a line break, and every box has its cap. Empty is allowed: it is written as "" (a true clear).
 */
export function validateStandardTextsContent(input: unknown, prefix = ""): { content: StandardTextsContent; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const root = isObj(input) ? input : {};
  const check = (path: string, raw: unknown, max: number, oneLine: boolean): string => {
    if (raw === undefined) return "";
    if (typeof raw !== "string") {
      errors[prefix + path] = "Must be text";
      return "";
    }
    const value = raw.replace(/\r\n?/g, "\n").trim();
    if (oneLine && value.includes("\n")) errors[prefix + path] = "Keep this on one line";
    else if (value.length > max) errors[prefix + path] = `Keep it under ${max} characters`;
    return value;
  };
  const rawTracker = isObj(root.trackerNotes) ? root.trackerNotes : {};
  const content: StandardTextsContent = {
    expectations: Array.from({ length: EXPECTATION_COUNT }, (_, i) => check(`expectations.${i}`, at(root.expectations, i), EXPECTATION_MAX, true)),
    disclaimer: check("disclaimer", root.disclaimer, DISCLAIMER_MAX, false),
    trackerNotes: {
      log: check("trackerNotes.log", rawTracker.log, TRACKER_NOTES_MAX, false),
      meals: check("trackerNotes.meals", rawTracker.meals, TRACKER_NOTES_MAX, false),
      activity: check("trackerNotes.activity", rawTracker.activity, TRACKER_NOTES_MAX, false),
    },
    overview: check("overview", root.overview, OVERVIEW_MAX, false),
    noteLines: Array.from({ length: NOTE_LINE_COUNT }, (_, i) => check(`noteLines.${i}`, at(root.noteLines, i), NOTE_LINE_MAX, true)),
  };
  return { content, errors };
}

/**
 * Validates untrusted input (for example a submitted form) into a Plan. Numeric strings are accepted.
 * Missing optional sections (mode, days, meals) fall back to defaults; present-but-wrong values are errors.
 */
export function validatePlan(input: unknown, options: ValidateOptions = {}): ValidationResult {
  const errors: Record<string, string> = {};
  const root = isObj(input) ? input : {};

  const checkNum = (path: string, raw: unknown, min: number, max: number, integer: boolean): number => {
    const n = num(raw);
    if (n === null) errors[path] = "Enter a number";
    else if (n < min || n > max) errors[path] = `Must be between ${min} and ${max}`;
    else if (integer && !Number.isInteger(n)) errors[path] = "Must be a whole number";
    return n ?? 0;
  };

  let mode: PlanMode = "meals";
  if (root.mode !== undefined) {
    if (root.mode === "meals" || root.mode === "macros") mode = root.mode;
    else errors.mode = "Choose meal plan or macros only";
  }

  const days = {} as Plan["days"];
  const rawDays = isObj(root.days) ? root.days : {};
  for (const diet of DIETS) {
    const rd = isObj(rawDays[diet]) ? (rawDays[diet] as Record<string, unknown>) : {};
    const name = rd.name === undefined ? DEFAULT_DAY_NAMES[diet] : typeof rd.name === "string" ? rd.name.trim() : "";
    if (name === "" || name.length > 24) errors[`days.${diet}.name`] = "Enter a name up to 24 characters";
    let enabled = true;
    if (rd.enabled !== undefined) {
      const b = asBool(rd.enabled);
      if (b === null) errors[`days.${diet}.enabled`] = "Choose shown or hidden";
      else enabled = b;
    }
    if (diet !== "refeed" && !enabled) errors[`days.${diet}.enabled`] = "This day cannot be hidden";
    days[diet] = { name, enabled };
  }

  const targets = {} as Plan["targets"];
  const rawTargets = isObj(root.targets) ? root.targets : {};
  for (const diet of DIETS) {
    const rt = isObj(rawTargets[diet]) ? (rawTargets[diet] as Record<string, unknown>) : {};
    const t = {} as DietTargets;
    for (const key of Object.keys(RANGES) as (keyof typeof RANGES)[]) {
      const [min, max, integer] = RANGES[key];
      t[key] = checkNum(`targets.${diet}.${key}`, rt[key], min, max, integer);
    }
    const water = rt.water;
    t.water =
      water === undefined || water === null || (typeof water === "string" && water.trim() === "")
        ? null
        : checkNum(`targets.${diet}.water`, water, 0, WATER_MAX, false);
    t.intraOn = false;
    if (rt.intraOn !== undefined) {
      const b = asBool(rt.intraOn);
      if (b === null) errors[`targets.${diet}.intraOn`] = "Choose on or off";
      else t.intraOn = b;
    }
    targets[diet as DietKey] = t;
  }

  const meals = {} as Plan["meals"];
  const rawMeals = isObj(root.meals) ? root.meals : {};
  for (const diet of DIETS) {
    const list: Meal[] = [];
    for (let i = 0; i < MAX_MEALS; i++) {
      const meal = {} as Meal;
      for (const slot of SLOTS) {
        const rawItem = at(at(rawMeals[diet], i), slot);
        const item = isObj(rawItem) ? rawItem : {};
        const path = `meals.${diet}.${i}.${slot}`;

        let food = "";
        if (typeof item.food === "string") food = item.food.trim();
        else if (item.food !== undefined) errors[`${path}.food`] = "Pick a food from the list";
        if (food.length > 80 || (food !== "" && options.knownFoods && !options.knownFoods.has(food.toLowerCase())))
          errors[`${path}.food`] = "Pick a food from the list";

        // An unused slot (no food) carries no amount.
        const amount = food === "" ? 0 : checkNum(`${path}.amount`, item.amount, 0, 5000, false);
        meal[slot] = { food, amount };
      }
      const rawMeal = at(rawMeals[diet], i);
      for (const box of ["salt", "noSalt"] as const) {
        const raw = at(rawMeal, box);
        const path = `meals.${diet}.${i}.${box}`;
        let value = "";
        if (typeof raw === "string") value = raw.trim();
        else if (raw !== undefined) errors[path] = "Pick an amount from the list";
        if (value !== "" && options.knownTsp) {
          const canonical = options.knownTsp.get(value.toLowerCase());
          if (canonical === undefined) errors[path] = "Pick an amount from the list";
          else value = canonical;
        }
        if (value.length > 40) errors[path] = "Pick an amount from the list";
        meal[box] = value;
      }
      list.push(meal);
    }
    meals[diet as DietKey] = list;
  }

  const rawIntra = isObj(root.intra) ? root.intra : {};
  const intra = { afterMeal: 2, salt: "", noSalt: "" };
  if (rawIntra.afterMeal !== undefined) intra.afterMeal = checkNum("intra.afterMeal", rawIntra.afterMeal, 1, MAX_INTRA_AFTER, true);
  for (const box of ["salt", "noSalt"] as const) {
    const raw = rawIntra[box];
    const path = `intra.${box}`;
    let value = "";
    if (typeof raw === "string") value = raw.trim();
    else if (raw !== undefined) errors[path] = "Pick an amount from the list";
    if (value !== "" && options.knownTsp) {
      const canonical = options.knownTsp.get(value.toLowerCase());
      if (canonical === undefined) errors[path] = "Pick an amount from the list";
      else value = canonical;
    }
    if (value.length > 40) errors[path] = "Pick an amount from the list";
    intra[box] = value;
  }

  const rotation = {} as Plan["rotation"];
  const rawRot = isObj(root.rotation) ? root.rotation : {};
  for (const day of WEEKDAYS) {
    const rd = isObj(rawRot[day]) ? (rawRot[day] as Record<string, unknown>) : {};
    const diet = rd.diet;
    const training = rd.training;
    if (!DIETS.includes(diet as DietKey)) errors[`rotation.${day}.diet`] = "Choose a day type";
    else if (!days[diet as DietKey].enabled) errors[`rotation.${day}.diet`] = "That day type is hidden";
    if (training !== "train" && training !== "rest") errors[`rotation.${day}.training`] = "Choose train or rest";
    rotation[day as Weekday] = {
      diet: DIETS.includes(diet as DietKey) ? (diet as DietKey) : "low",
      training: training === "train" ? "train" : "rest",
    };
  }

  const rawCardio = isObj(root.cardio) ? root.cardio : {};
  const cardio = { weeklyMinutes: 0, sessionsPerWeek: 0, minutesPerSession: 0, stepGoal: 0, notes: "" };
  for (const key of Object.keys(CARDIO_RANGES) as (keyof typeof CARDIO_RANGES)[]) {
    const [min, max, integer] = CARDIO_RANGES[key];
    cardio[key] = checkNum(`cardio.${key}`, rawCardio[key], min, max, integer);
  }
  if (typeof rawCardio.notes === "string") {
    cardio.notes = rawCardio.notes.trim();
    if (cardio.notes.length > MAX_CARDIO_NOTES) errors["cardio.notes"] = `Keep it under ${MAX_CARDIO_NOTES} characters`;
  } else if (rawCardio.notes !== undefined) errors["cardio.notes"] = "Notes must be text";

  // Training is all text. A missing section (a plan or form from before training was in the app) is an empty,
  // unmanaged programme; a value that is present must be text and fit its cell.
  const checkText = (path: string, raw: unknown, max: number): string => {
    if (raw === undefined) return "";
    if (typeof raw !== "string") {
      errors[path] = "Must be text";
      return "";
    }
    const value = raw.trim();
    if (value.length > max) errors[path] = `Keep it under ${max} characters`;
    return value;
  };
  const rawTraining = isObj(root.training) ? root.training : {};
  let managed = false;
  if (rawTraining.managed !== undefined) {
    const b = asBool(rawTraining.managed);
    if (b === null) errors["training.managed"] = "Choose on or off";
    else managed = b;
  }
  const training: Training = {
    managed,
    program: checkText("training.program", rawTraining.program, TRAINING_TOP_MAX),
    phase: checkText("training.phase", rawTraining.phase, TRAINING_TOP_MAX),
    span: checkText("training.span", rawTraining.span, TRAINING_TOP_MAX),
    days: {} as Training["days"],
  };
  const rawTrainingDays = isObj(rawTraining.days) ? rawTraining.days : {};
  for (const day of WEEKDAYS) {
    const rd = isObj(rawTrainingDays[day]) ? (rawTrainingDays[day] as Record<string, unknown>) : {};
    const exercises: Exercise[] = [];
    for (let i = 0; i < MAX_EXERCISES; i++) {
      const rawRow = at(rd.exercises, i);
      const row = isObj(rawRow) ? rawRow : {};
      const path = `training.days.${day}.exercises.${i}`;
      const exercise = {} as Exercise;
      for (const field of EXERCISE_FIELDS) exercise[field] = checkText(`${path}.${field}`, row[field], EXERCISE_MAX[field]);
      // The Logbook shows a row only when it has a name, so sets or notes without one would be lost to the client.
      if (exercise.name === "" && EXERCISE_FIELDS.some((f) => exercise[f] !== "") && !errors[`${path}.name`])
        errors[`${path}.name`] = "Enter the exercise name";
      exercises.push(exercise);
    }
    training.days[day as Weekday] = { session: checkText(`training.days.${day}.session`, rd.session, SESSION_MAX), exercises };
  }

  // Supplements are all text too, read the same way: a missing section is an empty, unmanaged list.
  const rawSupplements = isObj(root.supplements) ? root.supplements : {};
  let supplementsManaged = false;
  if (rawSupplements.managed !== undefined) {
    const b = asBool(rawSupplements.managed);
    if (b === null) errors["supplements.managed"] = "Choose on or off";
    else supplementsManaged = b;
  }
  const supplementRows: Supplement[] = [];
  for (let i = 0; i < MAX_SUPPLEMENTS; i++) {
    const rawRow = at(rawSupplements.rows, i);
    const row = isObj(rawRow) ? rawRow : {};
    const path = `supplements.rows.${i}`;
    const supplement = {} as Supplement;
    for (const field of SUPPLEMENT_FIELDS) supplement[field] = checkText(`${path}.${field}`, row[field], SUPPLEMENT_MAX[field]);
    // A dosage or note without a name would tell the client nothing about what to take.
    if (supplement.name === "" && SUPPLEMENT_FIELDS.some((f) => supplement[f] !== "") && !errors[`${path}.name`])
      errors[`${path}.name`] = "Enter the supplement name";
    supplementRows.push(supplement);
  }
  const supplements = { managed: supplementsManaged, rows: supplementRows };

  // The day tabs' notes and water, read the same way: a missing section is blank and unmanaged. Water is litres per
  // meal, empty meaning not set, as with the day's water target.
  const rawDayNotes = isObj(root.dayNotes) ? root.dayNotes : {};
  let dayNotesManaged = false;
  if (rawDayNotes.managed !== undefined) {
    const b = asBool(rawDayNotes.managed);
    if (b === null) errors["dayNotes.managed"] = "Choose on or off";
    else dayNotesManaged = b;
  }
  const rawNoteMeals = isObj(rawDayNotes.meals) ? rawDayNotes.meals : {};
  const noteMeals = {} as Plan["dayNotes"]["meals"];
  for (const diet of DIETS) {
    const list: MealNote[] = [];
    for (let i = 0; i < MAX_MEALS; i++) {
      const rawMeal = at(rawNoteMeals[diet], i);
      const meal = isObj(rawMeal) ? rawMeal : {};
      const path = `dayNotes.meals.${diet}.${i}`;
      const water = meal.water;
      list.push({
        notes: checkText(`${path}.notes`, meal.notes, MEAL_NOTES_MAX),
        water:
          water === undefined || water === null || (typeof water === "string" && water.trim() === "")
            ? null
            : checkNum(`${path}.water`, water, 0, MEAL_WATER_MAX, false),
      });
    }
    noteMeals[diet as DietKey] = list;
  }
  const dayNotes = {
    managed: dayNotesManaged,
    sensitivities: checkText("dayNotes.sensitivities", rawDayNotes.sensitivities, SENSITIVITIES_MAX),
    meals: noteMeals,
  };

  // The Dashboard tab's details, read the same way: a missing section is blank and unmanaged, and an empty date or
  // number is not set. A date of birth in the future is refused only when the caller gives today's date.
  const rawDashboard = isObj(root.dashboard) ? root.dashboard : {};
  let dashboardManaged = false;
  if (rawDashboard.managed !== undefined) {
    const b = asBool(rawDashboard.managed);
    if (b === null) errors["dashboard.managed"] = "Choose on or off";
    else dashboardManaged = b;
  }
  const isUnset = (raw: unknown) => raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "");
  const checkDate = (path: string, raw: unknown): string | null => {
    if (isUnset(raw)) return null;
    const value = typeof raw === "string" ? raw.trim() : "";
    if (!isRealIsoDate(value)) {
      errors[path] = "Enter a date";
      return null;
    }
    return value;
  };
  const checkOptionalNum = (path: string, raw: unknown, [min, max]: readonly [number, number], integer: boolean): number | null => {
    if (isUnset(raw)) return null;
    const n = checkNum(path, raw, min, max, integer);
    if (!errors[path] && !integer && Math.abs(Math.round(n * 10) - n * 10) > 1e-9) errors[path] = "Use at most one decimal";
    return n;
  };
  const checkBoundedDate = (path: string, raw: unknown): string | null => {
    const value = checkDate(path, raw);
    if (value !== null && (value < DATE_RANGE[0] || value > DATE_RANGE[1])) errors[path] = "Enter a date from 1900 to 2100";
    return value;
  };
  const dob = checkDate("dashboard.dob", rawDashboard.dob);
  if (dob !== null && dob <= DOB_AFTER) errors["dashboard.dob"] = "Enter a date after 1900";
  else if (dob !== null && options.today !== undefined && dob > options.today) errors["dashboard.dob"] = "Enter a date that is not in the future";
  const keyDates: KeyDate[] = [];
  for (let i = 0; i < MAX_KEY_DATES; i++) {
    const rawRow = at(rawDashboard.keyDates, i);
    const row = isObj(rawRow) ? rawRow : {};
    const path = `dashboard.keyDates.${i}`;
    const keyDate = { date: checkBoundedDate(`${path}.date`, row.date), event: checkText(`${path}.event`, row.event, KEY_DATE_EVENT_MAX) };
    // A date with no event would tell the client nothing; an event with no date yet is fine.
    if (keyDate.date !== null && keyDate.event === "" && !errors[`${path}.event`]) errors[`${path}.event`] = "Enter the event";
    keyDates.push(keyDate);
  }
  const rawFreeMeal = isObj(rawDashboard.freeMeal) ? rawDashboard.freeMeal : {};
  const dashboard: DashboardDetails = {
    managed: dashboardManaged,
    dob,
    heightFt: checkOptionalNum("dashboard.heightFt", rawDashboard.heightFt, HEIGHT_FT_RANGE, true),
    heightIn: checkOptionalNum("dashboard.heightIn", rawDashboard.heightIn, HEIGHT_IN_RANGE, false),
    prevStageWeight: checkOptionalNum("dashboard.prevStageWeight", rawDashboard.prevStageWeight, PREV_STAGE_WEIGHT_RANGE, false),
    endDate: checkBoundedDate("dashboard.endDate", rawDashboard.endDate),
    division: checkText("dashboard.division", rawDashboard.division, DIVISION_MAX),
    keyDates,
    freeMeal: Object.fromEntries(DIETS.map((d) => [d, checkText(`dashboard.freeMeal.${d}`, rawFreeMeal[d], FREE_MEAL_MAX)])) as DashboardDetails["freeMeal"],
  };

  // The standard texts, read the same way: a missing section is blank and unmanaged.
  const rawStandardTexts = isObj(root.standardTexts) ? root.standardTexts : {};
  let standardTextsManaged = false;
  if (rawStandardTexts.managed !== undefined) {
    const b = asBool(rawStandardTexts.managed);
    if (b === null) errors["standardTexts.managed"] = "Choose on or off";
    else standardTextsManaged = b;
  }
  const standardTextsContent = validateStandardTextsContent(rawStandardTexts, "standardTexts.");
  Object.assign(errors, standardTextsContent.errors);
  const standardTexts = { managed: standardTextsManaged, ...standardTextsContent.content };

  return Object.keys(errors).length > 0
    ? { ok: false, errors }
    : { ok: true, plan: { mode, days, targets, meals, intra, rotation, cardio, training, supplements, dayNotes, dashboard, standardTexts } };
}
