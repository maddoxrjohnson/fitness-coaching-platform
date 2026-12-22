import { count } from "drizzle-orm";
import { addDays, localDate, weekdayOf, zonedInstant } from "../lib/checkins/schedule";
import { type FoodBank, buildFoodBank } from "../lib/nutrition/calc";
import { savePlan } from "../lib/plan/save";
import { MASTER_STANDARD_TEXTS } from "../lib/plan/standard-texts-master";
import { dayTotals } from "../lib/plan/totals";
import { DIETS, type DietKey, type Plan, type PlanMode, type Slot, type Weekday, emptyPlan } from "../lib/plan/types";
import { DEMO_NOW } from "../lib/demo";
import { BIRTH_DATE, datePartNames, INTAKE_FORM_VERSION } from "../lib/intake/questions";
import { newIntakeToken } from "../lib/intake/token";
import { validateIntake } from "../lib/intake/validate";
import { WAIVER } from "../lib/intake/waiver";
import { applications, checkinSchedules, checkins, checkouts, clients, foods, intakes, questions, seasonings, trackerDays, tspOptions } from "./schema";
import type { Db } from "./types";

/** Small deterministic PRNG so the demo data is identical on every run. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = <T,>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)];

const SLEEP = ["about 7h", "6.5h on average", "7.5h, solid", "6h, a bit restless"];
const HUNGER = ["2 out of 5", "3 out of 5 late evening", "4 out of 5 on low days", "low all week"];
const TRAIN = ["Hit every session.", "Missed one session, travel.", "All sessions done, felt strong."];
const CARDIO = [
  "4 sessions, 35 min average, steps around 9k",
  "3 sessions, steps about 8k",
  "5 sessions, steps near 10k",
];
const ADHERENCE = ["Followed the plan fully.", "Missed one meal on the weekend.", "Ate out once, estimated the macros."];

function buildMessage(r: () => number, weight: number): string {
  return [
    `Avg weight ${weight}`,
    `Sleep ${pick(r, SLEEP)}`,
    `Hunger ${pick(r, HUNGER)}`,
    `Training: ${pick(r, TRAIN)}`,
    `Cardio: ${pick(r, CARDIO)}`,
    pick(r, ADHERENCE),
  ].join("\n");
}

const MARCUS_CURRENT = `Avg weight 189.6
Sleep about 7h, woke once most nights
Hunger 3 out of 5 late evening
Training: hit every session. Bench felt strong, left shoulder tight on overhead press
Cardio: 4 sessions, 38 min average, steps around 9.1k
Missed one meal Saturday, dinner out

Can I swap Thursday's refeed to Friday?`;

/** Generic demo foods (approximate common values per 100 g). The real food bank is imported, never committed. */
type DemoFood = [name: string, category: string, protein: number, carbs: number, fiber: number, fat: number, na: number, k: number, gramsPerUnit?: number, unit?: string];
const DEMO_FOODS: DemoFood[] = [
  ["White rice (cooked)", "carb", 2.7, 28.2, 0.4, 0.3, 1, 35],
  ["Oats (dry)", "carb", 13.2, 67.7, 10.1, 6.5, 6, 362],
  ["Sweet potato (baked)", "carb", 2, 20.7, 3.3, 0.1, 36, 475],
  ["Potato (boiled)", "carb", 1.9, 20.1, 1.8, 0.1, 5, 328],
  ["Bagel (plain)", "carb", 10, 53, 2.3, 1.6, 439, 150, 105, "bagel"],
  ["Rice cakes", "carb", 8.2, 81.5, 4.2, 2.8, 40, 120, 9, "cake"],
  ["Chicken breast (cooked)", "protein", 31, 0, 0, 3.6, 74, 256],
  ["Egg whites (liquid)", "protein", 10.9, 0.7, 0, 0.2, 166, 163],
  ["Whole egg", "protein", 12.6, 0.7, 0, 9.5, 142, 138, 50, "egg"],
  ["Turkey breast (cooked)", "protein", 29, 0, 0, 1.5, 60, 300],
  ["Cod (cooked)", "protein", 22.8, 0, 0, 0.9, 78, 244],
  ["Greek yogurt (nonfat)", "protein", 10.2, 3.6, 0, 0.4, 36, 141],
  ["Lean beef 95% (cooked)", "protein", 26, 0, 0, 5.5, 66, 318],
  ["Olive oil", "fat", 0, 0, 0, 100, 2, 1, 13.5, "tbsp"],
  ["Almonds", "fat", 21.2, 21.6, 12.5, 49.9, 1, 733],
  ["Avocado", "fat", 2, 8.5, 6.7, 14.7, 7, 485],
  ["Peanut butter", "fat", 25, 20, 6, 50, 426, 649, 16, "tbsp"],
  ["Banana", "fruit", 1.1, 22.8, 2.6, 0.3, 1, 358, 118, "banana"],
  ["Blueberries", "fruit", 0.7, 14.5, 2.4, 0.3, 1, 77],
  ["Apple", "fruit", 0.3, 13.8, 2.4, 0.2, 1, 107, 182, "apple"],
  ["Broccoli", "veg", 2.8, 6.6, 2.6, 0.4, 33, 316],
  ["Spinach", "veg", 2.9, 3.6, 2.2, 0.4, 79, 558],
  ["Vegetable of choice", "veg", 2, 7, 3, 0.3, 40, 300],
];

type Item = [Slot, string, number];
const TEMPLATES: Record<DietKey, Item[][]> = {
  high: [
    [["carb1", "Oats (dry)", 90], ["protein1", "Egg whites (liquid)", 250], ["fruit", "Banana", 1]],
    [["carb1", "White rice (cooked)", 250], ["protein1", "Chicken breast (cooked)", 180], ["veg", "Broccoli", 150]],
    [["carb1", "Sweet potato (baked)", 300], ["protein1", "Cod (cooked)", 220], ["fat1", "Olive oil", 1], ["veg", "Spinach", 100]],
    [["carb1", "White rice (cooked)", 250], ["protein1", "Turkey breast (cooked)", 200], ["fat1", "Avocado", 80], ["veg", "Broccoli", 150]],
    [["carb1", "Bagel (plain)", 2], ["protein1", "Greek yogurt (nonfat)", 250], ["fruit", "Blueberries", 100]],
  ],
  low: [
    [["carb1", "Oats (dry)", 60], ["protein1", "Egg whites (liquid)", 300], ["fat1", "Peanut butter", 1]],
    [["carb1", "White rice (cooked)", 220], ["protein1", "Chicken breast (cooked)", 200], ["veg", "Broccoli", 200]],
    [["protein1", "Cod (cooked)", 250], ["fat1", "Olive oil", 1], ["veg", "Spinach", 150], ["fruit", "Apple", 1]],
    [["carb1", "Potato (boiled)", 250], ["protein1", "Lean beef 95% (cooked)", 200], ["veg", "Vegetable of choice", 200]],
  ],
  refeed: [
    [["carb1", "Oats (dry)", 120], ["protein1", "Egg whites (liquid)", 250], ["fruit", "Banana", 2]],
    [["carb1", "White rice (cooked)", 350], ["protein1", "Chicken breast (cooked)", 180], ["veg", "Broccoli", 100]],
    [["carb1", "Bagel (plain)", 3], ["protein1", "Greek yogurt (nonfat)", 300], ["fruit", "Blueberries", 150]],
    [["carb1", "Sweet potato (baked)", 400], ["protein1", "Cod (cooked)", 220], ["veg", "Spinach", 100]],
    [["carb1", "White rice (cooked)", 300], ["protein1", "Turkey breast (cooked)", 200], ["fat1", "Avocado", 60]],
  ],
};

const asFood = (f: DemoFood) => ({
  name: f[0], proteinPer100: f[2], carbsPer100: f[3], fiberPer100: f[4], fatPer100: f[5],
  sodiumMgPer100: f[6], potassiumMgPer100: f[7], gramsPerUnit: f[8] ?? null, unitName: f[9] ?? null,
});

const ROTATION: [DietKey, "train" | "rest"][] = [
  ["high", "train"], ["low", "train"], ["high", "train"], ["refeed", "rest"], ["low", "train"], ["high", "train"], ["low", "rest"],
];

/** A made-up programme for the rotation's five training days: session name, then exercise, working sets and rep range. */
const PROGRAMME: [Weekday, string, [string, string, string][]][] = [
  ["mon", "Upper A", [["Bench press", "3", "6-8"], ["Chest-supported row", "3", "8-10"], ["Overhead press", "2", "8-10"], ["Lat pulldown", "2", "10-12"], ["Lateral raise", "3", "12-15"]]],
  ["tue", "Lower A", [["Back squat", "3", "5-8"], ["Romanian deadlift", "3", "8-10"], ["Leg press", "2", "10-12"], ["Leg curl", "2", "10-12"], ["Calf raise", "3", "10-15"]]],
  ["wed", "Arms and delts", [["Barbell curl", "3", "8-10"], ["Triceps pushdown", "3", "10-12"], ["Lateral raise", "3", "12-15"], ["Hammer curl", "2", "10-12"]]],
  ["fri", "Upper B", [["Incline dumbbell press", "3", "8-10"], ["Pull-up", "3", "6-10"], ["Cable fly", "2", "12-15"], ["Seated cable row", "2", "10-12"], ["Rear delt fly", "3", "12-15"]]],
  ["sat", "Lower B", [["Deadlift", "2", "4-6"], ["Bulgarian split squat", "3", "8-10"], ["Leg extension", "3", "12-15"], ["Leg curl", "2", "10-12"], ["Calf raise", "3", "10-15"]]],
];

/** A made-up supplement list, top to bottom: name, daily dosage, timing, with / without food, notes, link. Row 4 is left empty. */
const SUPPLEMENTS: [string, string, string, string, string, string][] = [
  ["Creatine monohydrate", "5", "Any time", "Either", "Grams, every day including rest days", ""],
  ["Vitamin D3", "2000 IU", "Morning", "With food", "", ""],
  ["Fish oil", "2 capsules", "With a meal", "With food", "", "https://example.com/fish-oil"],
  ["", "", "", "", "", ""],
  ["Magnesium glycinate", "200 mg", "Evening", "Either", "Can help with sleep", ""],
];

/** Made-up day-tab notes: the food sensitivities, then notes for the first meals of every day type and water for the first four. */
const SENSITIVITIES = "No shellfish. Lactose: small amounts are fine.";
const MEAL_NOTES = ["Eat within an hour of waking", "Pre-workout: 60-90 minutes before training", "Post-workout"];
const MEAL_WATER = [0.5, 0.75, 1, 0.5];

/** Made-up Dashboard details: key dates top to bottom (row 3 left empty, row 5 an event with no date yet), then free meals. */
const KEY_DATES: [string | null, string][] = [
  ["2026-11-02", "Progress photos"],
  ["2026-12-14", "Diet break week"],
  [null, ""],
  ["2027-03-20", "Peak week starts"],
  [null, "Posing practice with a coach"],
];
const FREE_MEALS: Record<DietKey, string> = { high: "Saturday dinner", low: "", refeed: "Pizza night" };

function basePlan(s: Spec, bank: FoodBank): Plan {
  const p = emptyPlan();
  p.mode = s.mode ?? "meals";
  DIETS.forEach((d, i) => {
    p.days[d] = { name: s.dayNames?.[i] ?? p.days[d].name, enabled: d === "refeed" ? (s.thirdEnabled ?? true) : true };
  });
  // gram foods scale with the client's size; unit foods (eggs, bananas, tbsp) stay whole
  const grams = new Set(DEMO_FOODS.filter((f) => f[8] === undefined).map((f) => f[0]));
  for (const d of DIETS) {
    TEMPLATES[d].forEach((meal, i) => {
      for (const [slot, food, amount] of meal) {
        p.meals[d][i][slot] = { food, amount: grams.has(food) ? Math.round((amount * s.scale) / 5) * 5 : amount };
      }
    });
    p.targets[d].meals = TEMPLATES[d].length;
  }
  p.targets.high.intraCarbs = 40;
  p.targets.high.intraOn = true;
  p.targets.refeed.intraCarbs = 60;
  p.targets.refeed.intraOn = true;
  // macro targets start out equal to what the meal plan adds up to, rounded, as a coach would set them
  for (const d of DIETS) {
    const t = dayTotals(p, d, bank);
    Object.assign(p.targets[d], {
      protein: Math.round(t.protein), carbs: Math.round(t.carbs), fat: Math.round(t.fat), fiber: Math.round(t.fiber),
      sodiumMg: Math.round(t.sodiumMg / 100) * 100, potassiumMg: Math.round(t.potassiumMg / 100) * 100,
    });
  }
  ROTATION.forEach(([diet, training], i) => {
    const day = (["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const)[i];
    p.rotation[day] = { diet: diet === "refeed" && !(s.thirdEnabled ?? true) ? "low" : diet, training };
  });
  p.cardio = { weeklyMinutes: 120, sessionsPerWeek: 4, minutesPerSession: 30, stepGoal: 9000, notes: "" };
  p.training = { ...p.training, managed: true, program: "Upper / lower split", phase: "Block 1", span: "6 weeks" };
  for (const [day, session, exercises] of PROGRAMME) {
    p.training.days[day].session = session;
    exercises.forEach(([name, workingSets, repRange], i) => {
      p.training.days[day].exercises[i] = { name, warmupSets: i === 0 ? "2" : "1", workingSets, repRange, rir: i < 2 ? "1-2" : "0-1", notes: "" };
    });
  }
  p.supplements.managed = true;
  SUPPLEMENTS.forEach(([name, dosage, timing, withFood, notes, link], i) => {
    p.supplements.rows[i] = { name, dosage, timing, withFood, notes, link };
  });
  p.dayNotes.managed = true;
  p.dayNotes.sensitivities = SENSITIVITIES;
  for (const d of DIETS) {
    MEAL_WATER.forEach((water, i) => {
      p.dayNotes.meals[d][i] = { notes: MEAL_NOTES[i] ?? "", water };
    });
  }
  p.dashboard = { ...p.dashboard, managed: true, dob: "1995-06-14", heightFt: 5, heightIn: 9.5, prevStageWeight: 174.2, endDate: "2027-04-03", division: "Demo classic division" };
  KEY_DATES.forEach(([date, event], i) => {
    p.dashboard.keyDates[i] = { date, event };
  });
  p.dashboard.freeMeal = { ...FREE_MEALS };
  p.standardTexts = { managed: true, ...structuredClone(MASTER_STANDARD_TEXTS) };
  return p;
}

/**
 * Fictional Daily Tracker rows built around the client's weekly weights: 3-7 weigh-ins a week whose average is the
 * week's weight, steps and cardio on most days, nothing after the demo clock. Its own PRNG, so check-ins stay as they were.
 */
function demoTracker(s: Spec, clientId: string, start: string, weekly: Map<number, number>): (typeof trackerDays.$inferInsert)[] {
  const r = rng(s.seed + 1000);
  const today = localDate(DEMO_NOW, s.timezone);
  const rows: (typeof trackerDays.$inferInsert)[] = [];
  for (let week = 1; week <= s.weeks; week++) {
    const dates = Array.from({ length: 7 }, (_, d) => addDays(start, 7 * (week - 1) + d));
    const logged = dates.filter((d) => d <= today);
    const weighIns = Math.min(3 + Math.floor(r() * 5), logged.length);
    // Shuffled, so the missed days move around.
    const weighed = new Set(logged.map((d) => ({ d, k: r() })).sort((a, b) => a.k - b.k).slice(0, weighIns).map((x) => x.d));
    const noise = [...weighed].map(() => (r() - 0.5) * 1.8);
    const shift = noise.reduce((a, b) => a + b, 0) / Math.max(noise.length, 1);
    let n = 0;
    for (const date of dates) {
      const done = date <= today;
      const steps = 9000 + (r() - 0.5) * 3000;
      const cardio = 20 + r() * 25;
      const cardioDay = r() < 0.6;
      const stepsDay = r() < 0.9;
      rows.push({
        clientId,
        date,
        week,
        weightLb: weighed.has(date) ? Math.round(((weekly.get(week) ?? s.start) + noise[n++] - shift) * 10) / 10 : null,
        steps: done && stepsDay ? Math.round(steps) : null,
        cardioMin: done && cardioDay ? Math.round(cardio) : null,
      });
    }
  }
  return rows;
}

type Scenario = "overdue" | "to_review" | "off_schedule" | "due" | "reviewed";

type Spec = {
  name: string;
  timezone: string;
  /** The main weekly check-in day. */
  weekday: number;
  /** Further check-in days beyond the main one. */
  extraDays?: number[];
  /** The client-local date of this cycle's due day at the demo clock. */
  currentDue: string;
  weeks: number;
  scale: number;
  scenario: Scenario;
  start: number;
  slope: number;
  seed: number;
  weights?: number[];
  currentMessage?: string;
  mode?: PlanMode;
  dayNames?: [string, string, string];
  thirdEnabled?: boolean;
  edits: { week: number; reason?: string; apply: (p: Plan) => void }[];
};

const SPECS: Spec[] = [
  {
    name: "Dana Whitfield", timezone: "America/New_York", weekday: 1, currentDue: "2026-10-26", weeks: 9,
    scale: 0.8, scenario: "overdue", start: 168.2, slope: -0.35, seed: 11,
    dayNames: ["Training day", "Rest day", "Refeed day"], thirdEnabled: false,
    edits: [{ week: 4, reason: "Hunger high on rest days", apply: (p) => { p.meals.low[2].fat2 = { food: "Almonds", amount: 20 }; } }],
  },
  {
    name: "Marcus Odell", timezone: "America/Chicago", weekday: 1, currentDue: "2026-10-26", weeks: 9,
    scale: 1, scenario: "to_review", start: 196.4, slope: -0.8, seed: 22,
    weights: [196.4, 195.2, 194.6, 193.1, 192.4, 191.8, 191.0, 190.3, 189.6],
    currentMessage: MARCUS_CURRENT,
    edits: [
      { week: 6, apply: (p) => { p.cardio.weeklyMinutes = 150; } },
      { week: 8, reason: "Weight stalled two weeks", apply: (p) => { p.meals.low[1].carb1.amount -= 30; } },
    ],
  },
  {
    name: "Tom Alvarez", timezone: "America/Los_Angeles", weekday: 1, currentDue: "2026-10-26", weeks: 14,
    scale: 1.15, scenario: "off_schedule", start: 214.5, slope: -0.4, seed: 33,
    edits: [{ week: 9, reason: "Training volume went up", apply: (p) => { p.meals.refeed[0].carb1.amount += 50; } }],
  },
  {
    name: "Priya Nair", timezone: "Australia/Sydney", weekday: 2, extraDays: [5], currentDue: "2026-10-27", weeks: 3,
    scale: 0.7, scenario: "due", start: 142, slope: -0.3, seed: 44,
    dayNames: ["High day", "Low day", "Medium day"], edits: [],
  },
  {
    name: "Elena Brandt", timezone: "Europe/Berlin", weekday: 1, currentDue: "2026-10-26", weeks: 22,
    scale: 0.75, scenario: "reviewed", start: 131.5, slope: -0.1, seed: 55, mode: "macros",
    edits: [
      { week: 12, reason: "Plateau for three weeks", apply: (p) => { p.targets.low.carbs -= 10; } },
      { week: 18, apply: (p) => { p.cardio.stepGoal = 10000; } },
    ],
  },
];

const MIN = 60_000;

/** A fictional date of birth as the intake form's three menus send it. */
function demoBirthDate(year: number, month: number, day: number): Record<string, string> {
  const names = datePartNames(BIRTH_DATE);
  return { [names.year]: String(year), [names.month]: String(month), [names.day]: String(day) };
}
/** As if the newest chat export was imported just before the demo clock, so a missing check-in reads as overdue. */
const EXPORT_COVERED_UNTIL = new Date(DEMO_NOW.getTime() - 5 * MIN);

/** Just what withStableIds needs of a database connection: PGlite has both. */
type RawSql = {
  query<T>(text: string): Promise<{ rows: T[] }>;
  exec(text: string): Promise<unknown>;
};

/**
 * Runs `seed` with ids that come out the same in every server process. Each instance of a hosted demo seeds its own
 * in-memory database, and pages link by id (/app/clients/<id>/plan), so with random ids a link one instance made
 * 404s on the next. While `seed` runs, every random uuid default becomes a hash of one counter; the seed's inserts
 * run one at a time in a fixed order, so each row gets the same id everywhere. The defaults go back to random after.
 */
export async function withStableIds(pg: RawSql, seed: () => Promise<void>): Promise<void> {
  const { rows } = await pg.query<{ t: string; c: string }>(
    "select table_name as t, column_name as c from information_schema.columns where table_schema = 'public' and column_default = 'gen_random_uuid()'",
  );
  const setDefault = (expr: string) =>
    pg.exec(rows.map(({ t, c }) => `alter table public."${t}" alter column "${c}" set default ${expr};`).join("\n"));
  await pg.exec("create sequence if not exists demo_seed_ids");
  if (rows.length) await setDefault("md5('demo-' || nextval('demo_seed_ids'))::uuid");
  try {
    await seed();
  } catch (err) {
    // Put the random defaults back, but rethrow the seed's own error: it is the one worth reading.
    if (rows.length) await setDefault("gen_random_uuid()").catch((e) => console.error("demo: restoring random ids failed", e));
    throw err;
  }
  if (rows.length) await setDefault("gen_random_uuid()");
}

/** Fills an empty database with generated, clearly fictional clients. Does nothing if clients already exist. */
export async function seedDemo(db: Db): Promise<void> {
  const [{ n }] = await db.select({ n: count() }).from(clients);
  if (n > 0) return;

  await db.insert(applications).values([
    {
      name: "Jordan Demo",
      email: "jordan@example.com",
      timezone: "America/Chicago",
      goal: "Add muscle through a spring cut and a first show.",
      experience: "Five years lifting, one season with a coach.",
      trainingDays: 5,
      notes: "Fictional demo applicant.",
      // On the demo clock, like the rest of the demo data: applied the evening before.
      createdAt: new Date(DEMO_NOW.getTime() - 20 * 60 * MIN),
    },
  ]);
  // A fictional applicant already converted, whose plan is being made, so the Pipeline shows a stage past Applied.
  const [onboarding] = await db
    .insert(clients)
    .values({ displayName: "Casey Demo", email: "casey@example.com", timezone: "America/Denver", status: "plan_in_progress", startDate: "2026-11-02" })
    .returning({ id: clients.id });
  await db.insert(applications).values({
    name: "Casey Demo",
    email: "casey@example.com",
    timezone: "America/Denver",
    goal: "Lose fat before summer while keeping strength.",
    experience: "Two years lifting on my own.",
    trainingDays: 4,
    notes: "Fictional demo applicant.",
    status: "converted",
    clientId: onboarding.id,
    createdAt: new Date(DEMO_NOW.getTime() - 9 * 24 * 60 * MIN),
  });
  // Three fictional questions from the site's /ask page, on the demo clock: two new (one asking for a free call), one
  // already answered.
  await db.insert(questions).values([
    {
      name: "Riley Demo",
      email: "riley@example.com",
      body: "Do you coach people who train at home with only dumbbells?",
      createdAt: new Date(DEMO_NOW.getTime() - 3 * 60 * MIN),
    },
    {
      name: "Avery Demo",
      email: "avery@example.com",
      body: "I want to get stronger for hiking. Could we talk before I sign up?",
      callTimes: "Tuesday or Thursday after 5 pm, Pacific.",
      createdAt: new Date(DEMO_NOW.getTime() - 90 * MIN),
    },
    {
      name: "Morgan Demo",
      email: "morgan@example.com",
      body: "Can I switch from month to month to paying upfront later?",
      createdAt: new Date(DEMO_NOW.getTime() - 3 * 24 * 60 * MIN),
      answeredAt: new Date(DEMO_NOW.getTime() - 2 * 24 * 60 * MIN),
    },
  ]);
  // One fictional waitlist entry with its intake, as if the site had been full (the demo sets no max, so it is not).
  const joinedAt = new Date(DEMO_NOW.getTime() - 26 * 60 * MIN);
  const [waiting] = await db
    .insert(checkouts)
    .values({
      name: "Jordan Demo",
      email: "jordan@example.com",
      phone: "(555) 555-0142",
      timezone: "America/New_York",
      plan: "upfront",
      months: 3,
      amountCents: 42000,
      currency: "USD",
      status: "waitlist",
      intakeNeeded: true,
      createdAt: joinedAt,
      intakeTokenAt: joinedAt,
      waitlistedAt: joinedAt,
    })
    .returning({ id: checkouts.id });
  const intake = validateIntake({ goal: "Build muscle without losing my running.", ...demoBirthDate(1994, 6, 12), height: "5 ft 8", weight: "160 lb", health: "None", checkinDay: "1", call: "yes", callTimes: "Weekday evenings after 6, Eastern.", agree: "on", signedName: "Jordan Demo" }, DEMO_NOW);
  if (!intake.ok) throw new Error("demo intake does not validate");
  const sentAt = new Date(joinedAt.getTime() + 20 * MIN);
  await db.insert(intakes).values({
    checkoutId: waiting.id,
    formVersion: INTAKE_FORM_VERSION,
    answers: intake.value.answers,
    checkinWeekday: intake.value.checkinWeekday,
    waiverVersion: WAIVER.version,
    waiverSha256: WAIVER.sha256,
    signedName: intake.value.signedName,
    signedAt: sentAt,
    submittedAt: sentAt,
  });
  // A second one already offered a spot a day ago (the offer lives 14 days). Its pay link's token was never kept, only
  // a hash of random bytes, so no link opens it; the demo refuses Offer a spot and the Pay button anyway.
  const offeredJoined = new Date(DEMO_NOW.getTime() - 9 * 24 * 60 * MIN);
  const [offered] = await db
    .insert(checkouts)
    .values({
      name: "Taylor Demo",
      email: "taylor@example.com",
      phone: "(555) 555-0143",
      timezone: "America/Chicago",
      plan: "monthly",
      months: 1,
      amountCents: 15000,
      currency: "USD",
      status: "waitlist",
      intakeNeeded: true,
      createdAt: offeredJoined,
      intakeTokenAt: offeredJoined,
      waitlistedAt: offeredJoined,
      offerTokenHash: newIntakeToken().hash,
      offeredAt: new Date(DEMO_NOW.getTime() - 24 * 60 * MIN),
    })
    .returning({ id: checkouts.id });
  const offeredIntake = validateIntake({ goal: "Lose fat and keep my strength.", ...demoBirthDate(1989, 11, 3), height: "5 ft 5", weight: "150 lb", health: "None", checkinDay: "3", call: "no", agree: "on", signedName: "Taylor Demo" }, DEMO_NOW);
  if (!offeredIntake.ok) throw new Error("demo intake does not validate");
  const offeredSent = new Date(offeredJoined.getTime() + 30 * MIN);
  await db.insert(intakes).values({
    checkoutId: offered.id,
    formVersion: INTAKE_FORM_VERSION,
    answers: offeredIntake.value.answers,
    checkinWeekday: offeredIntake.value.checkinWeekday,
    waiverVersion: WAIVER.version,
    waiverSha256: WAIVER.sha256,
    signedName: offeredIntake.value.signedName,
    signedAt: offeredSent,
    submittedAt: offeredSent,
    seenAt: new Date(offeredSent.getTime() + 60 * MIN),
  });
  // A third one who filled in the first form two hours ago but never sent the intake, so not in the queue.
  const unfinishedAt = new Date(DEMO_NOW.getTime() - 2 * 60 * MIN);
  await db.insert(checkouts).values({
    name: "Quinn Demo",
    email: "quinn@example.com",
    phone: "(555) 555-0144",
    timezone: "America/Denver",
    plan: "monthly",
    months: 1,
    amountCents: 15000,
    currency: "USD",
    status: "waitlist",
    intakeNeeded: true,
    createdAt: unfinishedAt,
    intakeTokenAt: unfinishedAt,
    waitlistedAt: unfinishedAt,
  });
  await db.insert(foods).values(DEMO_FOODS.map((f) => ({ ...asFood(f), category: f[1], source: "demo" })));
  const bank = buildFoodBank(DEMO_FOODS.map(asFood));
  // Generic demo values (table salt is about 575 mg sodium per 1/4 tsp); the real blocks are imported, never committed.
  await db.insert(seasonings).values([
    { position: 0, name: "Salt", sodiumMgPerQuarterTsp: 575, potassiumMgPerQuarterTsp: null, source: "demo" },
    { position: 1, name: "Salt substitute", sodiumMgPerQuarterTsp: null, potassiumMgPerQuarterTsp: 650, source: "demo" },
  ]);
  await db.insert(tspOptions).values(
    [["1/8 tsp", 0.125], ["1/4 tsp", 0.25], ["1/2 tsp", 0.5], ["3/4 tsp", 0.75], ["1 tsp", 1]].map(([label, teaspoons], position) => ({
      position, label: label as string, teaspoons: teaspoons as number,
    })),
  );

  for (const s of SPECS) {
    const r = rng(s.seed);
    const dueFor = (week: number) => addDays(s.currentDue, -7 * (s.weeks - week));

    const [c] = await db
      .insert(clients)
      .values({
        displayName: s.name,
        // Made-up contact details: example.com addresses and 555-01xx numbers, which are set aside for fiction.
        email: `${s.name.toLowerCase().replace(" ", ".")}@example.com`,
        phone: `(555) 555-01${s.seed}`,
        timezone: s.timezone,
        status: "active",
        startDate: dueFor(1),
        exportCoveredUntil: EXPORT_COVERED_UNTIL,
        trackerReadAt: EXPORT_COVERED_UNTIL,
      })
      .returning({ id: clients.id });
    await db.insert(checkinSchedules).values({
      clientId: c.id,
      effectiveFrom: dueFor(1),
      days: [s.weekday, ...(s.extraDays ?? [])].sort((a, b) => a - b),
      mainWeekday: s.weekday,
    });

    const weightFor = (week: number) =>
      s.weights?.[week - 1] ?? Math.round((s.start + s.slope * (week - 1) + (r() - 0.5)) * 10) / 10;

    const rows: (typeof checkins.$inferInsert)[] = [];
    for (let w = 1; w < s.weeks; w++) {
      const at = new Date(zonedInstant(dueFor(w), 8, s.timezone).getTime() + Math.floor(r() * 210) * MIN);
      const weight = weightFor(w);
      rows.push({
        clientId: c.id, receivedAt: at, week: w, body: buildMessage(r, weight), avgWeightLb: weight,
        reviewedAt: new Date(at.getTime() + 180 * MIN),
      });
    }

    // Check-ins on extra days (Priya's Fridays), already reviewed, so the multi-day client has nothing unsettled.
    for (let w = 1; w < s.weeks; w++) {
      for (let d = 1; d < 7; d++) {
        const date = addDays(dueFor(w), d);
        if (!s.extraDays?.includes(weekdayOf(date))) continue;
        const at = new Date(zonedInstant(date, 8, s.timezone).getTime() + Math.floor(r() * 120) * MIN);
        rows.push({ clientId: c.id, receivedAt: at, week: w, body: "Mid-week photos.", reviewedAt: new Date(at.getTime() + 120 * MIN) });
      }
    }

    const weight = weightFor(s.weeks);
    if (s.scenario === "to_review") {
      const at = new Date(zonedInstant(s.currentDue, 8, s.timezone).getTime() + 42 * MIN);
      rows.push({ clientId: c.id, receivedAt: at, week: s.weeks, body: s.currentMessage ?? buildMessage(r, weight), avgWeightLb: weight, reviewedAt: null });
    } else if (s.scenario === "off_schedule") {
      const at = new Date(zonedInstant(addDays(s.currentDue, -1), 18, s.timezone).getTime() + 15 * MIN);
      rows.push({ clientId: c.id, receivedAt: at, week: s.weeks, body: buildMessage(r, weight), avgWeightLb: weight, reviewedAt: null });
    } else if (s.scenario === "reviewed") {
      const at = new Date(zonedInstant(s.currentDue, 11, s.timezone).getTime() + 20 * MIN);
      rows.push({ clientId: c.id, receivedAt: at, week: s.weeks, body: buildMessage(r, weight), avgWeightLb: weight, reviewedAt: new Date(at.getTime() + 120 * MIN) });
    }
    await db.insert(checkins).values(rows);

    const weekly = new Map(rows.flatMap((k) => (k.avgWeightLb == null ? [] : [[k.week, k.avgWeightLb] as const])));
    await db.insert(trackerDays).values(demoTracker(s, c.id, dueFor(1), weekly.set(s.weeks, weight)));

    let plan = basePlan(s, bank);
    await savePlan(db, { clientId: c.id, plan, effectiveFromWeek: 1 });
    for (const e of [...s.edits].sort((a, b) => a.week - b.week)) {
      plan = structuredClone(plan);
      e.apply(plan);
      await savePlan(db, { clientId: c.id, plan, reason: e.reason, effectiveFromWeek: e.week });
    }
  }
}
