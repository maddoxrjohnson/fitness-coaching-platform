import { DEFAULT_DAY_NAMES, DIETS, SLOT_LABEL, WEEKDAYS, type DietKey, type Slot } from "./types";

const DAY_NAMES: Record<string, string> = {
  mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday", sun: "Sunday",
};
const TARGET_NAMES: Record<string, [string, string]> = {
  meals: ["meals", ""],
  protein: ["protein", " g"],
  carbs: ["carbs", " g"],
  fat: ["fat", " g"],
  fiber: ["fiber", " g"],
  sodiumMg: ["sodium", " mg"],
  potassiumMg: ["potassium", " mg"],
  intraCarbs: ["intra-workout carbs", " g"],
  intraOn: ["intra-workout", ""],
  water: ["water", ""],
};
const CARDIO_NAMES: Record<string, [string, string]> = {
  weeklyMinutes: ["Cardio minutes per week", " min"],
  sessionsPerWeek: ["Cardio sessions per week", ""],
  minutesPerSession: ["Cardio minutes per session", " min"],
  stepGoal: ["Daily step goal", " steps"],
  notes: ["Cardio notes", ""],
};

const TRAINING_TOP_NAMES: Record<string, string> = {
  managed: "Training programme managed in the dashboard",
  program: "Training programme name",
  phase: "Training phase / block",
  span: "Training span",
};
const EXERCISE_FIELD_NAMES: Record<string, string> = {
  name: "exercise",
  warmupSets: "warmup sets",
  workingSets: "working sets",
  repRange: "rep range",
  rir: "RIR",
  notes: "notes",
};

/** Plain-words name for a training path such as training.days.mon.exercises.2.repRange; null when it is not one. */
function trainingLabel(parts: string[]): string | null {
  const [, b, day, d, index, field] = parts;
  if (parts.length === 2 && Object.hasOwn(TRAINING_TOP_NAMES, b)) return TRAINING_TOP_NAMES[b];
  if (b !== "days" || !Object.hasOwn(DAY_NAMES, day)) return null;
  if (parts.length === 4 && d === "session") return `${DAY_NAMES[day]} session name`;
  if (parts.length === 6 && d === "exercises" && /^\d+$/.test(index) && Object.hasOwn(EXERCISE_FIELD_NAMES, field)) {
    const row = `${DAY_NAMES[day]} exercise ${Number(index) + 1}`;
    return field === "name" ? row : `${row} ${EXERCISE_FIELD_NAMES[field]}`;
  }
  return null;
}

const SUPPLEMENT_FIELD_NAMES: Record<string, string> = {
  name: "",
  dosage: "daily dosage",
  timing: "timing",
  withFood: "with / without food",
  notes: "notes",
  link: "link",
};

/** Plain-words name for a supplements path such as supplements.rows.2.dosage; null when it is not one. */
function supplementsLabel(parts: string[]): string | null {
  const [, b, index, field] = parts;
  if (parts.length === 2 && b === "managed") return "Supplements managed by the app";
  if (parts.length === 4 && b === "rows" && /^\d+$/.test(index) && Object.hasOwn(SUPPLEMENT_FIELD_NAMES, field)) {
    const row = `Supplement ${Number(index) + 1}`;
    return field === "name" ? row : `${row} ${SUPPLEMENT_FIELD_NAMES[field]}`;
  }
  return null;
}

/** The coach's own names for the three day types; falls back to the defaults. */
export type DayNames = Partial<Record<DietKey, string>>;

const isDiet = (s: string): s is DietKey => (DIETS as readonly string[]).includes(s);
const dayName = (d: string, names?: DayNames) => (isDiet(d) ? (names?.[d] ?? DEFAULT_DAY_NAMES[d]) : d);

/** Plain-words name for a day notes path such as dayNotes.meals.high.1.water; null when it is not one. */
function dayNotesLabel(parts: string[], names?: DayNames): string | null {
  const [, b, diet, index, field] = parts;
  if (parts.length === 2 && b === "managed") return "Day notes and water managed by the app";
  if (parts.length === 2 && b === "sensitivities") return "Food sensitivities";
  if (parts.length === 5 && b === "meals" && isDiet(diet) && /^\d+$/.test(index) && (field === "notes" || field === "water"))
    return `${dayName(diet, names)} meal ${Number(index) + 1} ${field}`;
  return null;
}

const DASHBOARD_TOP_NAMES: Record<string, string> = {
  managed: "Dashboard details managed by the app",
  dob: "Date of birth",
  heightFt: "Height (ft)",
  heightIn: "Height (in)",
  prevStageWeight: "Previous stage weight",
  endDate: "End date",
  division: "Division",
};

/** Plain-words name for a Dashboard details path such as dashboard.keyDates.2.event; null when it is not one. */
function dashboardLabel(parts: string[], names?: DayNames): string | null {
  const [, b, c, field] = parts;
  if (parts.length === 2 && Object.hasOwn(DASHBOARD_TOP_NAMES, b)) return DASHBOARD_TOP_NAMES[b];
  if (parts.length === 4 && b === "keyDates" && /^\d+$/.test(c) && (field === "date" || field === "event")) return `Key date ${Number(c) + 1} ${field}`;
  if (parts.length === 3 && b === "freeMeal" && isDiet(c)) return `${dayName(c, names)} free meal`;
  return null;
}

const TRACKER_NOTES_NAMES: Record<string, string> = {
  log: "Daily log and metrics notes",
  meals: "Daily Tracker meal plan notes",
  activity: "Activity notes",
};

/** Plain-words name for a standard texts path such as standardTexts.noteLines.3; null when it is not one. */
function standardTextsLabel(parts: string[]): string | null {
  const [, b, c] = parts;
  if (parts.length === 2 && b === "managed") return "Standard texts managed by the app";
  if (parts.length === 2 && b === "disclaimer") return "Disclaimer";
  if (parts.length === 2 && b === "overview") return "Meal plan overview";
  if (parts.length === 3 && b === "expectations" && /^\d+$/.test(c)) return `Expectation ${Number(c) + 1}`;
  if (parts.length === 3 && b === "noteLines" && /^\d+$/.test(c)) return `Day-tab note ${Number(c) + 1}`;
  if (parts.length === 3 && b === "trackerNotes" && Object.hasOwn(TRACKER_NOTES_NAMES, c)) return TRACKER_NOTES_NAMES[c];
  return null;
}

/** Plain-words name for a field path such as targets.low.carbs or meals.high.0.carb1.amount. */
export function fieldLabel(path: string, names?: DayNames): string {
  const [a, b, c, d, e] = path.split(".");
  if (a === "mode") return "Plan type";
  if (a === "days" && isDiet(b)) return c === "name" ? `Name of ${DEFAULT_DAY_NAMES[b].toLowerCase()}` : `${dayName(b, names)} shown`;
  if (a === "meals" && isDiet(b)) {
    if (d === "salt" || d === "noSalt") return `${dayName(b, names)} meal ${Number(c) + 1} ${d === "salt" ? "added salt" : "added no salt"} (tsp)`;
    const slot = SLOT_LABEL[d as Slot] ?? d;
    return `${dayName(b, names)} meal ${Number(c) + 1} ${slot} ${e === "food" ? "food" : "amount"}`;
  }
  if (a === "intra") return b === "afterMeal" ? "Intra-workout after meal" : b === "salt" ? "Intra-workout added salt (tsp)" : "Intra-workout added no salt (tsp)";
  if (a === "targets" && TARGET_NAMES[c]) return `${dayName(b, names)} ${TARGET_NAMES[c][0]}`;
  if (a === "rotation" && (WEEKDAYS as readonly string[]).includes(b))
    return `${DAY_NAMES[b]} ${c === "diet" ? "day type" : "training"}`;
  if (a === "cardio" && CARDIO_NAMES[b]) return CARDIO_NAMES[b][0];
  if (a === "training") return trainingLabel(path.split(".")) ?? path;
  if (a === "supplements") return supplementsLabel(path.split(".")) ?? path;
  if (a === "dayNotes") return dayNotesLabel(path.split("."), names) ?? path;
  if (a === "dashboard") return dashboardLabel(path.split("."), names) ?? path;
  if (a === "standardTexts") return standardTextsLabel(path.split(".")) ?? path;
  return path;
}

/** A field value with its unit where one is known, e.g. 165 g or Refeed day. */
export function valueLabel(path: string, v: string | number | boolean | null, names?: DayNames): string {
  if (v === null || v === "") return "none";
  const [a, b, c, , e] = path.split(".");
  if (typeof v === "boolean") return c === "intraOn" || a === "training" || a === "supplements" || a === "dayNotes" || a === "dashboard" || a === "standardTexts" ? (v ? "on" : "off") : v ? "shown" : "hidden";
  if (typeof v === "number") {
    // Meal amounts can be grams or a unit such as eggs, so no unit is added here.
    const unit = a === "targets" ? (TARGET_NAMES[c]?.[1] ?? "") : a === "cardio" ? (CARDIO_NAMES[b]?.[1] ?? "") : a === "dayNotes" ? " L" : a === "dashboard" && b === "prevStageWeight" ? " lbs" : "";
    return `${v.toLocaleString("en-US")}${unit}`;
  }
  if ((a === "cardio" && b === "notes") || a === "training" || a === "supplements" || a === "dayNotes" || a === "dashboard" || a === "standardTexts") return v;
  if (a === "rotation" && c === "diet") return dayName(v, names);
  if (a === "meals" && e === "food") return v;
  if (a === "days" || a === "mode") return a === "mode" ? (v === "meals" ? "Meal plan" : "Macros only") : v;
  return v.charAt(0).toUpperCase() + v.slice(1);
}

/**
 * A field's change in plain words, "old to new" (see `valueLabel`). A standard text can run to 1000 characters, so its
 * change is shown as "added", "cleared" or "edited" instead of both texts in full.
 */
export function changeLabel(path: string, oldValue: string | number | boolean | null, newValue: string | number | boolean | null, names?: DayNames): string {
  if (path.startsWith("standardTexts.") && (typeof oldValue === "string" || typeof newValue === "string")) {
    const had = oldValue !== null && oldValue !== "";
    const has = newValue !== null && newValue !== "";
    return had && has ? "edited" : has ? "added" : "cleared";
  }
  return `${valueLabel(path, oldValue, names)} to ${valueLabel(path, newValue, names)}`;
}

/** The coach's day names pulled out of a plan, for labelling its changes. */
export const dayNamesOf = (days: Record<DietKey, { name: string }>): DayNames =>
  Object.fromEntries(DIETS.map((d) => [d, days[d].name])) as DayNames;
