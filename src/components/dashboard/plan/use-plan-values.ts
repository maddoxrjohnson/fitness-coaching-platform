import { useState } from "react";
import { type Values, flattenValues, getAt, isEdited, setAt, toStrings } from "@/lib/plan/form";
import type { Plan } from "@/lib/plan/types";

/** The saved plan as the form starts from it: with the date of birth from the intake, when there is one to start. */
function startValues(initial: Plan, startDob: string | null): Values {
  const start = toStrings(initial) as Values;
  return startDob ? setAt(start, ["dashboard.dob", startDob]) : start;
}

/**
 * The parts that stand alone; the date of birth does too, inside the Dashboard details. The free meals stay with those:
 * `dashboard.managed` says whether an update writes them to the sheet, so it may not come without them.
 */
const ALONE = ["cardio", "supplements", "dashboard", "standardTexts"];

/**
 * The part of the plan a field belongs to, which follows a new version whole or not at all. Rows go by position, so half
 * of one list and half of another would make rows nobody wrote. Everything about the day types and the week is one part,
 * as each piece points at another's place: a day's meal count is its list's length, a day note and the intra row go by
 * the meal's number, and the rotation names day types and says which training days are rest.
 */
const partOf = (path: string): string => {
  if (path === "dashboard.dob") return path;
  const top = path.split(".")[0];
  return ALONE.includes(top) ? top : "week";
};

/**
 * The values with what a new version `changed`, but for the parts the coach has edited; the same object when nothing
 * moves. A part changed since the last save was `sent` is edited too: a value typed back meanwhile equals the old start.
 */
function follow(values: Values, from: Values, changed: [string, string][], sent: Values | null): Values {
  const edited = (path: string) => isEdited(from, values, path) || (sent !== null && isEdited(sent, values, path));
  const kept = new Set(flattenValues(from).flatMap(([path]) => (edited(path) ? [partOf(path)] : [])));
  const moved = changed.filter(([path]) => !kept.has(partOf(path)));
  return moved.length > 0 ? setAt(values, ...moved) : values;
}

/**
 * The plan editor's values, starting from the saved plan. The plan can be saved somewhere else while the editor is left
 * (a Bring in sheet step), and Next keeps a page it navigates away from with its state (React Activity): coming back, a
 * part the coach did not edit takes the new version, or the form would show the old plan as his edits and Save would put
 * it back. A part he edited stays exactly as he left it. `pending` says a save is under way.
 */
export function usePlanValues(initial: Plan, intakeDob: string | null, today: string, pending: boolean) {
  // The date of birth starts from the intake only when the plan has none, never over a date already there, and not after
  // today (the save would refuse it). Shown as an edit, so it reaches the plan (and the sheet, when the app writes its
  // Dashboard details) only when the coach saves.
  const startDob = intakeDob !== null && !initial.dashboard.dob && intakeDob <= today ? intakeDob : null;
  const [from, setFrom] = useState(() => ({ initial, start: startValues(initial, startDob) }));
  const [values, setValues] = useState(from.start);
  // The values the last save sent, until a new version comes.
  const [sent, setSent] = useState<Values | null>(null);
  const [wasPending, setWasPending] = useState(pending);
  if (pending !== wasPending) {
    setWasPending(pending);
    if (pending) setSent(values);
  }
  if (initial !== from.initial) {
    const start = startValues(initial, startDob);
    const changed = flattenValues(start).filter(([path, value]) => value !== getAt(from.start, path));
    setFrom({ initial, start });
    // A refresh can bring the same version again, during a save too.
    if (changed.length > 0) {
      setSent(null);
      setValues(follow(values, from.start, changed, sent));
    }
  }
  return { values, setValues, dobFromIntake: startDob !== null && getAt(values, "dashboard.dob") === startDob };
}
