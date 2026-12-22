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
  type Meal,
  type Plan,
  type PlanMode,
  type Supplement,
  type StandardTextsContent,
  type SupplementField,
  type Training,
} from "./types";

type ValidationResult =
  | { ok: true; plan: Plan }
  | { ok: false; errors: Record<string, string> };

type ValidateOptions = {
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
const EXERCISE_MAX: Record<ExerciseField, number> = {
  name: 80,
  warmupSets: 20,
  workingSets: 20,
  repRange: 20,
  rir: 20,
  notes: 300,
};
const SESSION_MAX = 80;
/** Programme name, phase / block and span. */
const TRAINING_TOP_MAX = 60;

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
const DOB_AFTER = "1900-01-01";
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

function toNumber(v: unknown): number | null {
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

type Raw = Record<string, unknown>;
const rec = (v: unknown): Raw => (isObj(v) ? v : {});

/** Whether an optional value was left out: missing, null, or an empty box in a form. */
const isUnset = (raw: unknown) => raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "");

const PICK_AMOUNT = "Pick an amount from the list";

/** The checks every section uses. Each records its error under the field's path, and returns a usable value either way. */
function fieldChecks(errors: Record<string, string>, options: ValidateOptions) {
  const num = (path: string, raw: unknown, min: number, max: number, integer: boolean): number => {
    const n = toNumber(raw);
    if (n === null) errors[path] = "Enter a number";
    else if (n < min || n > max) errors[path] = `Must be between ${min} and ${max}`;
    else if (integer && !Number.isInteger(n)) errors[path] = "Must be a whole number";
    return n ?? 0;
  };
  /** A number with at most one decimal, or null when it is not set. */
  const oneDecimal = (path: string, raw: unknown, [min, max]: readonly [number, number]): number | null => {
    if (isUnset(raw)) return null;
    const n = num(path, raw, min, max, false);
    if (!errors[path] && Math.abs(Math.round(n * 10) - n * 10) > 1e-9) errors[path] = "Use at most one decimal";
    return n;
  };
  const text = (path: string, raw: unknown, max: number): string => {
    if (raw === undefined) return "";
    if (typeof raw !== "string") {
      errors[path] = "Must be text";
      return "";
    }
    const value = raw.trim();
    if (value.length > max) errors[path] = `Keep it under ${max} characters`;
    return value;
  };
  /** A switch: `fallback` when it is missing or is neither on nor off. */
  const flag = (path: string, raw: unknown, fallback = false, message = "Choose on or off"): boolean => {
    if (raw === undefined) return fallback;
    const b = asBool(raw);
    if (b === null) errors[path] = message;
    return b ?? fallback;
  };
  /** An added salt or no salt box: a TSP OPTIONS label, or "" for none. */
  const tsp = (path: string, raw: unknown): string => {
    let value = "";
    if (typeof raw === "string") value = raw.trim();
    else if (raw !== undefined) errors[path] = PICK_AMOUNT;
    if (value !== "" && options.knownTsp) {
      const canonical = options.knownTsp.get(value.toLowerCase());
      if (canonical === undefined) errors[path] = PICK_AMOUNT;
      else value = canonical;
    }
    if (value.length > 40) errors[path] = PICK_AMOUNT;
    return value;
  };
  /** A calendar date as ISO text, or null when it is not set. */
  const date = (path: string, raw: unknown): string | null => {
    if (isUnset(raw)) return null;
    const value = typeof raw === "string" ? raw.trim() : "";
    if (!isRealIsoDate(value)) {
      errors[path] = "Enter a date";
      return null;
    }
    return value;
  };
  const dateInRange = (path: string, raw: unknown): string | null => {
    const value = date(path, raw);
    if (value !== null && (value < DATE_RANGE[0] || value > DATE_RANGE[1])) errors[path] = "Enter a date from 1900 to 2100";
    return value;
  };
  return { errors, options, num, oneDecimal, text, flag, tsp, date, dateInRange };
}
type Checks = ReturnType<typeof fieldChecks>;

function readMode(raw: unknown, { errors }: Checks): PlanMode {
  if (raw === undefined || raw === "meals" || raw === "macros") return raw ?? "meals";
  errors.mode = "Choose meal plan or macros only";
  return "meals";
}

function readDays(raw: Raw, { errors, flag }: Checks): Plan["days"] {
  const days = {} as Plan["days"];
  for (const diet of DIETS) {
    const rd = rec(raw[diet]);
    const name = rd.name === undefined ? DEFAULT_DAY_NAMES[diet] : typeof rd.name === "string" ? rd.name.trim() : "";
    if (name === "" || name.length > 24) errors[`days.${diet}.name`] = "Enter a name up to 24 characters";
    const enabled = flag(`days.${diet}.enabled`, rd.enabled, true, "Choose shown or hidden");
    if (diet !== "refeed" && !enabled) errors[`days.${diet}.enabled`] = "This day cannot be hidden";
    days[diet] = { name, enabled };
  }
  return days;
}

function readTargets(raw: Raw, { num, flag }: Checks): Plan["targets"] {
  const targets = {} as Plan["targets"];
  for (const diet of DIETS) {
    const rt = rec(raw[diet]);
    const t = {} as DietTargets;
    for (const key of Object.keys(RANGES) as (keyof typeof RANGES)[]) {
      const [min, max, integer] = RANGES[key];
      t[key] = num(`targets.${diet}.${key}`, rt[key], min, max, integer);
    }
    t.water = isUnset(rt.water) ? null : num(`targets.${diet}.water`, rt.water, 0, WATER_MAX, false);
    t.intraOn = flag(`targets.${diet}.intraOn`, rt.intraOn);
    targets[diet] = t;
  }
  return targets;
}

function readMeals(raw: Raw, { errors, options, num, tsp }: Checks): Plan["meals"] {
  const readMeal = (rawMeal: unknown, mealPath: string): Meal => {
    const meal = {} as Meal;
    for (const slot of SLOTS) {
      const item = rec(at(rawMeal, slot));
      const path = `${mealPath}.${slot}`;
      let food = "";
      if (typeof item.food === "string") food = item.food.trim();
      else if (item.food !== undefined) errors[`${path}.food`] = "Pick a food from the list";
      if (food.length > 80 || (food !== "" && options.knownFoods && !options.knownFoods.has(food.toLowerCase())))
        errors[`${path}.food`] = "Pick a food from the list";
      // An unused slot (no food) carries no amount.
      meal[slot] = { food, amount: food === "" ? 0 : num(`${path}.amount`, item.amount, 0, 5000, false) };
    }
    meal.salt = tsp(`${mealPath}.salt`, at(rawMeal, "salt"));
    meal.noSalt = tsp(`${mealPath}.noSalt`, at(rawMeal, "noSalt"));
    return meal;
  };
  const meals = {} as Plan["meals"];
  for (const diet of DIETS) meals[diet] = Array.from({ length: MAX_MEALS }, (_, i) => readMeal(at(raw[diet], i), `meals.${diet}.${i}`));
  return meals;
}

function readIntra(raw: Raw, { num, tsp }: Checks): Plan["intra"] {
  return {
    afterMeal: raw.afterMeal === undefined ? 2 : num("intra.afterMeal", raw.afterMeal, 1, MAX_INTRA_AFTER, true),
    salt: tsp("intra.salt", raw.salt),
    noSalt: tsp("intra.noSalt", raw.noSalt),
  };
}

function readRotation(raw: Raw, days: Plan["days"], { errors }: Checks): Plan["rotation"] {
  const rotation = {} as Plan["rotation"];
  for (const day of WEEKDAYS) {
    const { diet, training } = rec(raw[day]);
    const known = DIETS.includes(diet as DietKey);
    if (!known) errors[`rotation.${day}.diet`] = "Choose a day type";
    else if (!days[diet as DietKey].enabled) errors[`rotation.${day}.diet`] = "That day type is hidden";
    if (training !== "train" && training !== "rest") errors[`rotation.${day}.training`] = "Choose train or rest";
    rotation[day] = { diet: known ? (diet as DietKey) : "low", training: training === "train" ? "train" : "rest" };
  }
  return rotation;
}

function readCardio(raw: Raw, { errors, num }: Checks): Plan["cardio"] {
  const cardio = { weeklyMinutes: 0, sessionsPerWeek: 0, minutesPerSession: 0, stepGoal: 0, notes: "" };
  for (const key of Object.keys(CARDIO_RANGES) as (keyof typeof CARDIO_RANGES)[]) {
    const [min, max, integer] = CARDIO_RANGES[key];
    cardio[key] = num(`cardio.${key}`, raw[key], min, max, integer);
  }
  if (typeof raw.notes === "string") {
    cardio.notes = raw.notes.trim();
    if (cardio.notes.length > MAX_CARDIO_NOTES) errors["cardio.notes"] = `Keep it under ${MAX_CARDIO_NOTES} characters`;
  } else if (raw.notes !== undefined) errors["cardio.notes"] = "Notes must be text";
  return cardio;
}

/**
 * Training is all text. A missing section (a plan or form from before training was in the app) is an empty, unmanaged
 * programme; a value that is present must be text and fit its cell. The sections below are read the same way.
 */
function readTraining(raw: Raw, { errors, flag, text }: Checks): Training {
  const training: Training = {
    managed: flag("training.managed", raw.managed),
    program: text("training.program", raw.program, TRAINING_TOP_MAX),
    phase: text("training.phase", raw.phase, TRAINING_TOP_MAX),
    span: text("training.span", raw.span, TRAINING_TOP_MAX),
    days: {} as Training["days"],
  };
  const rawDays = rec(raw.days);
  for (const day of WEEKDAYS) {
    const rd = rec(rawDays[day]);
    const exercises = Array.from({ length: MAX_EXERCISES }, (_, i) => {
      const row = rec(at(rd.exercises, i));
      const path = `training.days.${day}.exercises.${i}`;
      const exercise = {} as Exercise;
      for (const field of EXERCISE_FIELDS) exercise[field] = text(`${path}.${field}`, row[field], EXERCISE_MAX[field]);
      // The Logbook shows a row only when it has a name, so sets or notes without one would be lost to the client.
      if (exercise.name === "" && EXERCISE_FIELDS.some((f) => exercise[f] !== "") && !errors[`${path}.name`])
        errors[`${path}.name`] = "Enter the exercise name";
      return exercise;
    });
    training.days[day] = { session: text(`training.days.${day}.session`, rd.session, SESSION_MAX), exercises };
  }
  return training;
}

function readSupplements(raw: Raw, { errors, flag, text }: Checks): Plan["supplements"] {
  return {
    managed: flag("supplements.managed", raw.managed),
    rows: Array.from({ length: MAX_SUPPLEMENTS }, (_, i) => {
      const row = rec(at(raw.rows, i));
      const path = `supplements.rows.${i}`;
      const supplement = {} as Supplement;
      for (const field of SUPPLEMENT_FIELDS) supplement[field] = text(`${path}.${field}`, row[field], SUPPLEMENT_MAX[field]);
      // A dosage or note without a name would tell the client nothing about what to take.
      if (supplement.name === "" && SUPPLEMENT_FIELDS.some((f) => supplement[f] !== "") && !errors[`${path}.name`])
        errors[`${path}.name`] = "Enter the supplement name";
      return supplement;
    }),
  };
}

/** The day tabs' notes and water. Water is litres per meal, empty meaning not set, as with the day's water target. */
function readDayNotes(raw: Raw, { num, flag, text }: Checks): Plan["dayNotes"] {
  const managed = flag("dayNotes.managed", raw.managed);
  const rawMeals = rec(raw.meals);
  const meals = {} as Plan["dayNotes"]["meals"];
  for (const diet of DIETS) {
    meals[diet] = Array.from({ length: MAX_MEALS }, (_, i) => {
      const { notes, water } = rec(at(rawMeals[diet], i));
      const path = `dayNotes.meals.${diet}.${i}`;
      return {
        notes: text(`${path}.notes`, notes, MEAL_NOTES_MAX),
        water: isUnset(water) ? null : num(`${path}.water`, water, 0, MEAL_WATER_MAX, false),
      };
    });
  }
  return { managed, sensitivities: text("dayNotes.sensitivities", raw.sensitivities, SENSITIVITIES_MAX), meals };
}

/** The Dashboard tab's details. A date of birth in the future is refused only when the caller gives today's date. */
function readDashboard(raw: Raw, { errors, options, num, oneDecimal, text, flag, date, dateInRange }: Checks): DashboardDetails {
  const managed = flag("dashboard.managed", raw.managed);
  const dob = date("dashboard.dob", raw.dob);
  if (dob !== null && dob <= DOB_AFTER) errors["dashboard.dob"] = "Enter a date after 1900";
  else if (dob !== null && options.today !== undefined && dob > options.today) errors["dashboard.dob"] = "Enter a date that is not in the future";
  const keyDates = Array.from({ length: MAX_KEY_DATES }, (_, i) => {
    const row = rec(at(raw.keyDates, i));
    const path = `dashboard.keyDates.${i}`;
    const keyDate = { date: dateInRange(`${path}.date`, row.date), event: text(`${path}.event`, row.event, KEY_DATE_EVENT_MAX) };
    // A date with no event would tell the client nothing; an event with no date yet is fine.
    if (keyDate.date !== null && keyDate.event === "" && !errors[`${path}.event`]) errors[`${path}.event`] = "Enter the event";
    return keyDate;
  });
  const freeMeal = rec(raw.freeMeal);
  return {
    managed,
    dob,
    heightFt: isUnset(raw.heightFt) ? null : num("dashboard.heightFt", raw.heightFt, ...HEIGHT_FT_RANGE, true),
    heightIn: oneDecimal("dashboard.heightIn", raw.heightIn, HEIGHT_IN_RANGE),
    prevStageWeight: oneDecimal("dashboard.prevStageWeight", raw.prevStageWeight, PREV_STAGE_WEIGHT_RANGE),
    endDate: dateInRange("dashboard.endDate", raw.endDate),
    division: text("dashboard.division", raw.division, DIVISION_MAX),
    keyDates,
    freeMeal: Object.fromEntries(DIETS.map((d) => [d, text(`dashboard.freeMeal.${d}`, freeMeal[d], FREE_MEAL_MAX)])) as DashboardDetails["freeMeal"],
  };
}

function readStandardTexts(raw: Raw, { errors, flag }: Checks): Plan["standardTexts"] {
  const managed = flag("standardTexts.managed", raw.managed);
  const texts = validateStandardTextsContent(raw, "standardTexts.");
  Object.assign(errors, texts.errors);
  return { managed, ...texts.content };
}

/**
 * Validates untrusted input (for example a submitted form) into a Plan. Numeric strings are accepted.
 * Missing optional sections (mode, days, meals) fall back to defaults; present-but-wrong values are errors.
 */
export function validatePlan(input: unknown, options: ValidateOptions = {}): ValidationResult {
  const errors: Record<string, string> = {};
  const root = rec(input);
  const checks = fieldChecks(errors, options);
  const mode = readMode(root.mode, checks);
  const days = readDays(rec(root.days), checks);
  const plan: Plan = {
    mode,
    days,
    targets: readTargets(rec(root.targets), checks),
    meals: readMeals(rec(root.meals), checks),
    intra: readIntra(rec(root.intra), checks),
    rotation: readRotation(rec(root.rotation), days, checks),
    cardio: readCardio(rec(root.cardio), checks),
    training: readTraining(rec(root.training), checks),
    supplements: readSupplements(rec(root.supplements), checks),
    dayNotes: readDayNotes(rec(root.dayNotes), checks),
    dashboard: readDashboard(rec(root.dashboard), checks),
    standardTexts: readStandardTexts(rec(root.standardTexts), checks),
  };
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, plan };
}
