import type { ReactNode } from "react";
import type { ExampleTicket, ExampleTotals } from "@/lib/site/example-ticket";
import CheckinPhotos from "./CheckinPhotos";
import { COUNT_STATE, STRIP_LABELS } from "./motion";

/** The Sign up slip: the intake form's answers. */
const INTAKE = [
  ["Goal", "Contest prep"],
  ["Training", "5 days a week"],
  ["Schedule", "Lifts at 6 am"],
  ["Check-in day", "Monday"],
  ["Dietary restrictions", "Celiac"],
] as const;

/** The Training slip: what the training plan sets. */
const TRAINING = [
  ["Split", "Upper, lower, push, pull, legs"],
  ["Exercises", "For your weak points"],
  ["Weekly sets", "12 to 16 a muscle"],
  ["Steps", "10,000 a day"],
  ["Cardio", "5 × 25 min, fasted or post-training"],
] as const;

/** A paper slip's header row: what it is, and the Example mark (every slip is an example; the receipts are not). */
function SlipHead({ children }: { children: ReactNode }) {
  return (
    <div className="o-h">
      <span>{children}</span>
      <span className="ex">Example</span>
    </div>
  );
}

/**
 * The totals strip at a slip's foot, in Exo 2. Its digits may count (motion), so screen readers get a copy of the
 * final numbers instead.
 */
function Strip({ label, totals, off }: { label: string; totals: ExampleTotals; off?: boolean }) {
  return (
    <div className={off ? "o-st off" : "o-st"}>
      <p className="o-sl">{label}</p>
      <p className="o-sv" aria-hidden="true">
        <span>
          <b>{totals.protein}</b>
          <small>g protein</small>
        </span>
        <span>
          <b>{totals.carbs}</b>
          <small>g carbs</small>
        </span>
        <span>
          <b>{totals.fat}</b>
          <small>g fat</small>
        </span>
        <span>
          <b>{totals.calories}</b>
          <small>kcal</small>
        </span>
      </p>
      <p className="sr-only">
        {totals.protein} g protein, {totals.carbs} g carbs, {totals.fat} g fat, {totals.calories} kcal
      </p>
    </div>
  );
}

/** The meal's foods and grams; with `macros`, each food's protein, carbs and fat under its name. */
function MealRows({ t, macros, caption }: { t: ExampleTicket; macros?: boolean; caption?: string }) {
  return (
    <table className="o-rows">
      {caption ? <caption className="o-cap">{caption}</caption> : null}
      <thead className="sr-only">
        <tr>
          <th scope="col">Food</th>
          <th scope="col">Amount</th>
        </tr>
      </thead>
      <tbody>
        {t.rows.map((r) => (
          <tr key={r.food}>
            <th scope="row">
              {r.food}
              {macros ? (
                <>
                  <span className="pcf" aria-hidden="true">
                    P <b>{r.protein}</b> · C <b>{r.carbs}</b> · F <b>{r.fat}</b>
                  </span>
                  <span className="sr-only">
                    : {r.protein} g protein, {r.carbs} g carbs, {r.fat} g fat
                  </span>
                </>
              ) : null}
            </th>
            <td>{r.grams} g</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** A slip's list of answers or settings, a term and its value on each line. */
function SlipList({ items }: { items: readonly (readonly [string, string])[] }) {
  return (
    <dl className="o-dl">
      {items.map(([term, value]) => (
        <div key={term}>
          <dt>{term}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The Nutrition slip's "Day targets" line, in the P · C · F shorthand, with a spoken copy. */
function DayTargets({ t }: { t: ExampleTicket }) {
  const g = t.targets;
  return (
    <p className="o-tg">
      <span>Day targets</span>
      <b aria-hidden="true">
        {g.protein} P · {g.carbs} C · {g.fat} F · {g.calories} kcal
      </b>
      <span className="sr-only">
        : {g.protein} g protein, {g.carbs} g carbs, {g.fat} g fat, {g.calories} kcal
      </span>
    </p>
  );
}

/**
 * The method's paper slips, one per step: the intake form, the nutrition (the day's targets and a meal computed from
 * a tiny food bank with the app's own maths, src/lib/site/example-ticket.ts), the training and the check-in with its
 * changes. This is a slip's content above its totals strip, and its accessible name.
 */
function slipLayer(chapter: number, t: ExampleTicket): { label: string; body: ReactNode } {
  if (chapter === 0) {
    return {
      label: "Example intake form",
      body: (
        <>
          <SlipHead>Intake form</SlipHead>
          <SlipList items={INTAKE} />
        </>
      ),
    };
  }
  if (chapter === 1) {
    return {
      label: "Example nutrition plan, training day",
      body: (
        <>
          <SlipHead>Nutrition, training day</SlipHead>
          <DayTargets t={t} />
          <MealRows t={t} macros caption="Meal 2" />
        </>
      ),
    };
  }
  if (chapter === 2) {
    return {
      label: "Example training plan",
      body: (
        <>
          <SlipHead>Training</SlipHead>
          <SlipList items={TRAINING} />
        </>
      ),
    };
  }
  return {
    label: "Example check-in: week 6",
    body: (
      <>
        <SlipHead>Check-in, week 6</SlipHead>
        <div className="o-pr">
          <CheckinPhotos sizes="150px" className="pr" />
        </div>
        {t.change.map((c) => (
          <p key={c.label} className="chg">
            <span>Meal 2, {c.label}</span>
            <span className="ch">
              <del>
                <span className="sr-only">was </span>
                {c.from} g
              </del>{" "}
              <span aria-hidden="true">→</span>{" "}
              <ins>
                <span className="sr-only">now </span>
                {c.to} g
              </ins>
            </span>
          </p>
        ))}
      </>
    ),
  };
}

/** Each step's totals strip: the meal on Nutrition, the meal after the changes on Adjust, none on the other two. */
function SlipStrip({ chapter, t }: { chapter: number; t: ExampleTicket }) {
  const label = STRIP_LABELS[chapter];
  const totals = [null, t.totals, null, t.after][chapter];
  return label && totals ? <Strip label={label} totals={totals} /> : null;
}

const STAMP = (
  <p className="stamp surface-panel" aria-hidden="true">
    Calculated to the gram
  </p>
);

/** A chapter's own slip on its felt spot. */
export function Slip({ chapter, t }: { chapter: number; t: ExampleTicket }) {
  const { label, body } = slipLayer(chapter, t);
  return (
    <figure className="obj-s" aria-label={label}>
      <span className="obj-spot surface-felt" aria-hidden="true" />
      <div className="pap surface-paper">
        {body}
        <SlipStrip chapter={chapter} t={t} />
        {chapter === COUNT_STATE ? STAMP : null}
      </div>
    </figure>
  );
}

/**
 * The one slip the held method shows (large screens with motion): the four slips as layers over one totals strip that
 * moves between their numbers. Hidden unless held, and always from screen readers, since each chapter keeps its own.
 * It is served on Sign up, so the held layout is whole before any script. Sign up has no strip, so the strip is there
 * but off, holding Nutrition's label and final numbers for the motion to move from; the stamp shows only on Nutrition.
 * `steps` is the steps' names, in order.
 */
export function HeldSlip({ steps, t }: { steps: readonly string[]; t: ExampleTicket }) {
  return (
    <figure className="obj counted" data-s="0" aria-hidden="true">
      <span className="spot surface-felt" />
      <div className="pap pap-pin surface-paper">
        {steps.map((step, i) => (
          <div key={step} className={i === 0 ? "pl on" : "pl"}>
            {slipLayer(i, t).body}
          </div>
        ))}
        <Strip label={STRIP_LABELS[COUNT_STATE]} totals={t.totals} off />
        {STAMP}
      </div>
    </figure>
  );
}
