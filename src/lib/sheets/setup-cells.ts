import { type ClientSchedule, localDate, mainWeekdayOn } from "../checkins/schedule";
import type { CellValues } from "./coaching-cells";

/** The client record fields behind the template's CLIENT SETUP block (on its Coaching tab): the time zone and check-in schedule, and Day 1. */
export type ClientSetup = ClientSchedule & {
  /** YYYY-MM-DD, or null before Day 1 is set. */
  startDate: string | null;
};

/** The template's check-in day dropdown takes these words, Monday first. */
const WEEKDAY_WORD = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
/** Sheets and Excel count days from 1899-12-30, so a YYYY-MM-DD date becomes a serial number a date-formatted cell shows. */
export function dateSerial(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86_400_000);
}

/**
 * The client record's setup values, keyed by the cell of the template's CLIENT SETUP block (on its Coaching tab) that
 * holds each one: check-in day (O10, the main weekly day of the schedule in force on the client's date at `at`; left
 * out with no schedule) and start date (O11, left out until set). The client file has no such tab and the app writes
 * neither cell to it: `coachingExpressions` reads O10 and O11 from here for the client tabs' formulas, and works the
 * time-zone shift out itself.
 *
 * Not included: the show date (R11, which `coachingExpressions` takes from the client record) and the billing cells
 * (O12, Q12). The cardio notes (B13) come from the plan (`planToCoachingCells`).
 */
export function clientSetupCells(client: ClientSetup, at: Date): CellValues {
  const cells: CellValues = {};
  const main = mainWeekdayOn(client, localDate(at, client.timezone));
  if (main !== null) cells.O10 = WEEKDAY_WORD[main];
  if (client.startDate) cells.O11 = dateSerial(client.startDate);
  return cells;
}
