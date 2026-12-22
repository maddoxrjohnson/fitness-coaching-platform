export const DIETS = ["high", "low", "refeed"] as const;
/** Internal day ids; they match the workbook's three day tabs. Display names are customizable per plan. */
export type DietKey = (typeof DIETS)[number];

export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type Weekday = (typeof WEEKDAYS)[number];
export const WEEKDAY_NAMES: Record<Weekday, string> = {
  mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday", sun: "Sunday",
};

export const SLOTS = ["carb1", "carb2", "protein1", "protein2", "fat1", "fat2", "fruit", "veg"] as const;
export type Slot = (typeof SLOTS)[number];

export const SLOT_LABEL: Record<Slot, string> = {
  carb1: "Carb 1",
  carb2: "Carb 2",
  protein1: "Protein 1",
  protein2: "Protein 2",
  fat1: "Fat 1",
  fat2: "Fat 2",
  fruit: "Fruit",
  veg: "Veg",
};

/** Which food-bank category each slot draws from. */
export const SLOT_CATEGORY: Record<Slot, string> = {
  carb1: "carb",
  carb2: "carb",
  protein1: "protein",
  protein2: "protein",
  fat1: "fat",
  fat2: "fat",
  fruit: "fruit",
  veg: "veg",
};

export const MAX_MEALS = 8;

export const DEFAULT_DAY_NAMES: Record<DietKey, string> = {
  high: "High day",
  low: "Low day",
  refeed: "Refeed day",
};

export type DietTargets = {
  meals: number;
  protein: number;
  carbs: number;
  fat: number;
  fiber: number;
  sodiumMg: number;
  potassiumMg: number;
  /** Carbs taken intra-workout, in grams. */
  intraCarbs: number;
  /** Whether this day type has an intra-workout row (the Coaching panel's On/Off). */
  intraOn: boolean;
  /** Daily water target in the sheet's own unit (Coaching J5:J7); null when not set. */
  water: number | null;
};

/** The intra-workout row's placement and its salt boxes, shared by all day types (Coaching R10, O14, R14). */
export type IntraConfig = {
  /** The intra row follows this meal (1 to MAX_INTRA_AFTER); it is skipped if the day has fewer meals. */
  afterMeal: number;
  /** TSP OPTIONS labels, or "" for none. */
  salt: string;
  noSalt: string;
};

/** The day tabs have an intra row after each of meals 1 to 7. */
export const MAX_INTRA_AFTER = 7;
/** The food bank row that turns grams of carbs into macros (Food Menu A20). */
export const INTRA_FOOD = "Carbs from intraworkout";

/** One slot in a meal: a food from the food bank (by name) and how much of it. Empty food means unused. */
export type MealItem = { food: string; amount: number };
/**
 * A meal: its eight slots plus the day tab's per-meal ADDED SALT and ADDED NO SALT boxes. Each box holds
 * one of the food bank's TSP OPTIONS labels, or "" for none.
 */
export type Meal = Record<Slot, MealItem> & { salt: string; noSalt: string };

export type DayPlan = { diet: DietKey; training: "train" | "rest" };

export type DayConfig = { name: string; enabled: boolean };

/** "meals": the coach edits foods and amounts. "macros": the coach sets macro targets only. */
export type PlanMode = "meals" | "macros";

export type Cardio = {
  weeklyMinutes: number;
  sessionsPerWeek: number;
  minutesPerSession: number;
  stepGoal: number;
  /** Free-text cardio notes the coach writes for the client (sheet cell B13). */
  notes: string;
};

/** The Training Plan tab has nine exercise rows per weekday. */
export const MAX_EXERCISES = 9;

/** One exercise row, in the tab's column order (A to F). All text, kept as the coach typed it ("8-10", "2-3"). */
export const EXERCISE_FIELDS = ["name", "warmupSets", "workingSets", "repRange", "rir", "notes"] as const;
export type ExerciseField = (typeof EXERCISE_FIELDS)[number];
export type Exercise = Record<ExerciseField, string>;

/** A weekday's session: its name and always MAX_EXERCISES rows. A row's position is its row on the sheet, so gaps are kept. */
export type TrainingDay = { session: string; exercises: Exercise[] };

/**
 * The training programme, shaped like the client sheet's Training Plan tab. Train/rest per weekday stays in the rotation.
 * `managed` says the app owns the tab's programme cells. It is false for every plan saved before training was in the
 * app, so a programme the coach built by hand on a sheet is left alone until it is read in or switched on.
 */
export type Training = {
  managed: boolean;
  program: string;
  phase: string;
  span: string;
  days: Record<Weekday, TrainingDay>;
};

/** The Supplements tab has fifteen rows. */
export const MAX_SUPPLEMENTS = 15;

/** One supplement row, in the tab's column order (A to F). All text, kept as the coach typed it. */
export const SUPPLEMENT_FIELDS = ["name", "dosage", "timing", "withFood", "notes", "link"] as const;
export type SupplementField = (typeof SUPPLEMENT_FIELDS)[number];
export type Supplement = Record<SupplementField, string>;

/**
 * The supplement list, shaped like the client sheet's Supplements tab: always MAX_SUPPLEMENTS rows, a row's position
 * being its row on the sheet, so gaps are kept. `managed` says the app owns the tab's rows, as with `Training`: false
 * for every plan saved before supplements were in the app, so a list typed by hand on a sheet is left alone.
 */
export type Supplements = { managed: boolean; rows: Supplement[] };

/** One meal's box on a day tab: the notes beside its foods and its water in litres (null when not set). */
export type MealNote = { notes: string; water: number | null };

/**
 * The day tabs' notes and water: the food sensitivities (one text, written to all three day tabs) and, per day type,
 * always MAX_MEALS meal notes, a note's position being its meal. Only the first targets[day].meals are used.
 * `managed` says the app owns these boxes, as with `Supplements`: false for every plan saved before day notes were in
 * the app, so notes typed by hand on a sheet are left alone.
 */
export type DayNotes = { managed: boolean; sensitivities: string; meals: Record<DietKey, MealNote[]> };

/** The Dashboard tab's key dates box has six rows. */
export const MAX_KEY_DATES = 6;

/** One key date row on the Dashboard: an ISO date (null when not set) and its event. */
export type KeyDate = { date: string | null; event: string };
export const KEY_DATE_FIELDS = ["date", "event"] as const satisfies readonly (keyof KeyDate)[];

/**
 * The Dashboard tab's client details the coach types: date of birth and end date (ISO dates), height in feet and
 * inches, the previous stage weight in lbs, the division, always MAX_KEY_DATES key dates (a row's position is its row
 * on the sheet, so gaps are kept) and the free meal per day type. Name, email and phone come from the client record,
 * not the plan. `managed` says the app owns these cells, as with `DayNotes`: false for every plan saved before
 * Dashboard details were in the app, so details typed by hand on a sheet are left alone.
 */
export type DashboardDetails = {
  managed: boolean;
  dob: string | null;
  heightFt: number | null;
  heightIn: number | null;
  prevStageWeight: number | null;
  endDate: string | null;
  division: string;
  keyDates: KeyDate[];
  freeMeal: Record<DietKey, string>;
};

/** The Dashboard's expectations box has five lines (B32:B36). */
export const EXPECTATION_COUNT = 5;
/** The day tabs' notes box has seven lines (H11:H17). */
export const NOTE_LINE_COUNT = 7;

/**
 * The standard texts of a client sheet: always EXPECTATION_COUNT expectations and the disclaimer on the Dashboard,
 * the Daily Tracker's three notes boxes (log and metrics, meal plan, activity), and the day tabs' meal plan overview
 * and always NOTE_LINE_COUNT note lines (one copy, written to all three day tabs). The coach's defaults share this
 * shape.
 */
export type StandardTextsContent = {
  expectations: string[];
  disclaimer: string;
  trackerNotes: { log: string; meals: string; activity: string };
  overview: string;
  noteLines: string[];
};

/**
 * The standard texts in a plan. `managed` says the app owns these cells, as with `DashboardDetails`: false for every
 * plan saved before standard texts were in the app, so texts typed by hand on a sheet are left alone.
 */
export type StandardTexts = { managed: boolean } & StandardTextsContent;

/** A client's coaching plan: the values the coach sets by hand. */
export type Plan = {
  mode: PlanMode;
  /** Names and visibility of the three day types. The first two are always on; the third can be hidden. */
  days: Record<DietKey, DayConfig>;
  targets: Record<DietKey, DietTargets>;
  /** Always MAX_MEALS meals per day; only the first targets[day].meals are used. */
  meals: Record<DietKey, Meal[]>;
  intra: IntraConfig;
  rotation: Record<Weekday, DayPlan>;
  cardio: Cardio;
  training: Training;
  supplements: Supplements;
  dayNotes: DayNotes;
  dashboard: DashboardDetails;
  standardTexts: StandardTexts;
};

/** Calories follow the workbook: protein x4 + carbs x4 + fat x9. */
export const targetCalories = (t: Pick<DietTargets, "protein" | "carbs" | "fat">): number =>
  t.protein * 4 + t.carbs * 4 + t.fat * 9;

const blankTargets = (): DietTargets => ({
  meals: 4,
  protein: 0,
  carbs: 0,
  fat: 0,
  fiber: 0,
  sodiumMg: 0,
  potassiumMg: 0,
  intraCarbs: 0,
  intraOn: false,
  water: null,
});

const blankMeal = (): Meal => ({
  ...(Object.fromEntries(SLOTS.map((s) => [s, { food: "", amount: 0 }])) as Record<Slot, MealItem>),
  salt: "",
  noSalt: "",
});

const blankMeals = (): Meal[] => Array.from({ length: MAX_MEALS }, blankMeal);

const blankExercise = (): Exercise =>
  Object.fromEntries(EXERCISE_FIELDS.map((f) => [f, ""])) as Exercise;

/** No programme, and not managed by the app. */
export const blankTraining = (): Training => ({
  managed: false,
  program: "",
  phase: "",
  span: "",
  days: Object.fromEntries(
    WEEKDAYS.map((d) => [d, { session: "", exercises: Array.from({ length: MAX_EXERCISES }, blankExercise) }]),
  ) as Training["days"],
});

const blankSupplement = (): Supplement =>
  Object.fromEntries(SUPPLEMENT_FIELDS.map((f) => [f, ""])) as Supplement;

/** No supplements, and not managed by the app. */
export const blankSupplements = (): Supplements => ({
  managed: false,
  rows: Array.from({ length: MAX_SUPPLEMENTS }, blankSupplement),
});

const blankMealNote = (): MealNote => ({ notes: "", water: null });

/** No sensitivities, notes or water, and not managed by the app. */
export const blankDayNotes = (): DayNotes => ({
  managed: false,
  sensitivities: "",
  meals: Object.fromEntries(DIETS.map((d) => [d, Array.from({ length: MAX_MEALS }, blankMealNote)])) as DayNotes["meals"],
});

const blankKeyDate = (): KeyDate => ({ date: null, event: "" });

/** No details, key dates or free meals, and not managed by the app. */
export const blankDashboard = (): DashboardDetails => ({
  managed: false,
  dob: null,
  heightFt: null,
  heightIn: null,
  prevStageWeight: null,
  endDate: null,
  division: "",
  keyDates: Array.from({ length: MAX_KEY_DATES }, blankKeyDate),
  freeMeal: Object.fromEntries(DIETS.map((d) => [d, ""])) as DashboardDetails["freeMeal"],
});

/** Every box of the standard texts, empty. */
export const blankTexts = (): StandardTextsContent => ({
  expectations: Array.from({ length: EXPECTATION_COUNT }, () => ""),
  disclaimer: "",
  trackerNotes: { log: "", meals: "", activity: "" },
  overview: "",
  noteLines: Array.from({ length: NOTE_LINE_COUNT }, () => ""),
});

/** No standard texts, and not managed by the app. */
export const blankStandardTexts = (): StandardTexts => ({ managed: false, ...blankTexts() });

export function emptyPlan(): Plan {
  return {
    mode: "meals",
    days: Object.fromEntries(DIETS.map((d) => [d, { name: DEFAULT_DAY_NAMES[d], enabled: true }])) as Plan["days"],
    targets: { high: blankTargets(), low: blankTargets(), refeed: blankTargets() },
    meals: { high: blankMeals(), low: blankMeals(), refeed: blankMeals() },
    intra: { afterMeal: 2, salt: "", noSalt: "" },
    rotation: Object.fromEntries(
      WEEKDAYS.map((d) => [d, { diet: "low", training: "rest" }]),
    ) as Plan["rotation"],
    cardio: { weeklyMinutes: 0, sessionsPerWeek: 0, minutesPerSession: 0, stepGoal: 0, notes: "" },
    training: blankTraining(),
    supplements: blankSupplements(),
    dayNotes: blankDayNotes(),
    dashboard: blankDashboard(),
    standardTexts: blankStandardTexts(),
  };
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

function merge<T>(base: T, over: unknown): T {
  // A null default is an optional number (water), so a saved number replaces it.
  if (base === null) return (typeof over === "number" && Number.isFinite(over) ? over : null) as T;
  if (Array.isArray(base)) {
    const o = Array.isArray(over) ? over : [];
    return base.map((b, i) => merge(b, o[i])) as T;
  }
  if (isObj(base)) {
    const o = isObj(over) ? over : {};
    return Object.fromEntries(Object.entries(base).map(([k, b]) => [k, merge(b, o[k])])) as T;
  }
  return typeof over === typeof base && over !== undefined && over !== null ? (over as T) : base;
}

/** Fills anything missing (for example a plan saved before meals existed) from an empty plan. */
export function withDefaults(raw: unknown): Plan {
  const plan = merge(emptyPlan(), raw);
  // `merge` reads a null default as an optional number, so the Dashboard's optional dates are taken here, and only
  // when they are ISO text (YYYY-MM-DD).
  const saved = isObj(raw) && isObj(raw.dashboard) ? raw.dashboard : {};
  const date = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  plan.dashboard.dob = date(saved.dob);
  plan.dashboard.endDate = date(saved.endDate);
  const keyDates: unknown[] = Array.isArray(saved.keyDates) ? saved.keyDates : [];
  plan.dashboard.keyDates.forEach((row, i) => {
    const s = keyDates[i];
    row.date = date(isObj(s) ? s.date : undefined);
  });
  return plan;
}
