import { describe, expect, it } from "vitest";
import { addDays, type ClientSchedule, type ScheduleRule, type WeekBoundary } from "../checkins/schedule";
import { dateSerial } from "./setup-cells";
import { buildWeeks, parseTrackerRows, planStartWeek, reviewedWeek, type TrackerDay, weeklySummaries } from "./tracker";

/** 7 Sept 2026, a date serial. */
const START = 46272;

/** A blank tracker as Sheets returns it, dates filled for `weeks` weeks; `cells` sets [row, column] by sheet row and 0-based column. */
function grid(weeks: number, cells: [row: number, column: number, value: unknown][] = []): unknown[][] {
  const rows: unknown[][] = Array.from({ length: 417 }, () => []);
  rows[0] = ["Week", "Date", "Bodyweight", "Steps", "Avg Weight", "Avg Steps", "Δ Avg Wt", "Cardio (min)", "Weekly Cardio", "vs Target"];
  for (let n = 1; n <= 52; n++) {
    const first = 6 + 8 * (n - 1);
    rows[first - 5][0] = `Week ${n}`;
    rows[first + 7 - 5][1] = "Weekly Average";
    for (let d = 0; d < 7; d++) rows[first + d - 5][1] = n <= weeks ? START + 7 * (n - 1) + d : "";
  }
  for (const [row, column, value] of cells) rows[row - 5][column] = value;
  return rows;
}

describe("parseTrackerRows", () => {
  it("refuses a tab laid out differently, naming only labels", () => {
    const moved = grid(1);
    moved[0][2] = "Weight";
    expect(() => parseTrackerRows(moved)).toThrow(/"Bodyweight"/);
    const week = grid(1);
    week[1][0] = "Week 2";
    expect(() => parseTrackerRows(week)).toThrow(/A6/);
    expect(() => parseTrackerRows([])).toThrow(/not laid out/);
  });

  it("turns serials into ISO dates and numbers the weeks by block", () => {
    const { days, ignored } = parseTrackerRows(grid(2));
    expect(days).toHaveLength(14);
    expect(days[0]).toEqual({ date: "2026-09-07", week: 1, weightLb: null, steps: null, cardioMin: null });
    expect(days[7]).toMatchObject({ date: "2026-09-14", week: 2 });
    expect(days[13]).toMatchObject({ date: "2026-09-20", week: 2 });
    expect(ignored).toBe(0);
  });

  it("reads the last block and leaves the Weekly Average rows out", () => {
    const { days } = parseTrackerRows(grid(52, [[420, 2, 180], [421, 2, 999]]));
    expect(days).toHaveLength(364);
    expect(days.at(-1)).toMatchObject({ week: 52, weightLb: 180 });
  });

  it("skips days whose date is blank or not a whole number", () => {
    const { days } = parseTrackerRows(grid(1, [[6, 1, ""], [7, 1, START + 0.5], [8, 1, "soon"]]));
    expect(days.map((d) => d.date)).toEqual(["2026-09-10", "2026-09-11", "2026-09-12", "2026-09-13"]);
  });

  it("leaves bad entries null and counts them", () => {
    const { days, ignored } = parseTrackerRows(grid(1, [[6, 2, "about 180"], [6, 3, 8000], [7, 3, -1], [8, 7, "#VALUE!"], [9, 2, -5], [10, 2, true]]));
    expect(days[0]).toMatchObject({ weightLb: null, steps: 8000 });
    expect(days[1].steps).toBeNull();
    expect(days[2].cardioMin).toBeNull();
    expect(ignored).toBe(5);
  });

  it("takes 0 as a real entry for steps and cardio, but not for weight", () => {
    const { days, ignored } = parseTrackerRows(grid(1, [[6, 2, 0], [6, 3, 0], [6, 7, 0]]));
    expect(days[0]).toMatchObject({ weightLb: null, steps: 0, cardioMin: 0 });
    expect(ignored).toBe(1);
  });

  it("counts each entry on a row with no date, and a blank cell not at all", () => {
    const { days, ignored } = parseTrackerRows(grid(0, [[6, 2, 180], [6, 3, 5000], [7, 2, "  "]]));
    expect(days).toEqual([]);
    expect(ignored).toBe(2);
  });

  it("keeps one row for a repeated date and counts the other's entries", () => {
    const { days, ignored } = parseTrackerRows(grid(1, [[7, 1, START], [7, 2, 180]]));
    expect(days.filter((d) => d.date === "2026-09-07")).toHaveLength(1);
    expect(ignored).toBe(1);
  });

  it("round-trips dates across a leap day", () => {
    const start = dateSerial("2028-02-27");
    const { days } = parseTrackerRows(grid(1).map((row, i) => (i >= 1 && i <= 7 ? [row[0], start + i - 1] : row)));
    expect(days.map((d) => d.date)).toEqual(["2028-02-27", "2028-02-28", "2028-02-29", "2028-03-01", "2028-03-02", "2028-03-03", "2028-03-04"]);
    expect(days.map((d) => dateSerial(d.date))).toEqual(days.map((_, i) => start + i));
  });

  it("copes with the short rows Sheets returns", () => {
    const rows = grid(1).slice(0, 4).map((r) => r.slice(0, 2));
    rows[0] = grid(1)[0];
    expect(parseTrackerRows(rows).days).toHaveLength(3);
  });
});

/** Rules with main weekday `main`; 0 Sunday, 1 Monday. */
const rule = (effectiveFrom: string, main: number, weekBoundary: WeekBoundary = "starts", days = [main]): ScheduleRule => ({
  effectiveFrom, days, mainWeekday: main, perDay: 1, photoGapMinutes: 180, deadlineHour: 12, weekBoundary,
});
const schedule = (...rules: ScheduleRule[]): ClientSchedule => ({ timezone: "UTC", rules });
const MONDAY = schedule(rule("2026-09-01", 1));
const MONDAY_ENDS = schedule(rule("2026-09-01", 1, "ends"));
const TARGETS = { cardioMinutes: 120, stepGoal: 9000 };

/** 7 Sept 2026 is a Monday. Day `n` from then, as a tracker row; `week` is its sheet block. */
const at = (n: number, more: Partial<TrackerDay> = {}): TrackerDay => ({ date: addDays("2026-09-07", n), week: Math.floor(n / 7) + 1, weightLb: null, steps: null, cardioMin: null, ...more });
/** Sheet weeks from the Monday: all seven days, with entries by day of the week. */
const week = (n: number, entries: Record<number, Partial<TrackerDay>> = {}) => [0, 1, 2, 3, 4, 5, 6].map((o) => at(7 * (n - 1) + o, entries[o]));
/** `count` days from 7 Sept, each with a weight, so every week has data. */
const logged = (count: number) => Array.from({ length: count }, (_, n) => at(n, { weightLb: 180 }));
const ranges = (days: TrackerDay[], s: ClientSchedule) => weeklySummaries(days, TARGETS, s).map((w) => `${w.week}: ${w.firstDate} ${w.lastDate}`);

describe("buildWeeks", () => {
  it("opens a week on the main day when check-in day starts the week", () => {
    expect(ranges(logged(14), MONDAY)).toEqual(["1: 2026-09-07 2026-09-13", "2: 2026-09-14 2026-09-20"]);
  });

  it("opens a week the day after the main day when check-in day ends it", () => {
    expect(ranges(logged(16), MONDAY_ENDS)).toEqual(["1: 2026-09-07 2026-09-07", "2: 2026-09-08 2026-09-14", "3: 2026-09-15 2026-09-21", "4: 2026-09-22 2026-09-28"]);
  });

  it("keeps all of check-in day's entries in the week it ends", () => {
    const days = [at(0, { weightLb: 1 }), at(1, { weightLb: 200 }), at(7, { weightLb: 100, steps: 5000, cardioMin: 30 }), at(8, { weightLb: 300 })];
    const [, ended] = weeklySummaries(days, TARGETS, MONDAY_ENDS);
    expect(ended).toMatchObject({ firstDate: "2026-09-08", lastDate: "2026-09-14", avgWeight: 150, avgSteps: 5000, cardioMin: 30 });
  });

  it("makes one short week when the main day moves earlier, leaving past weeks alone", () => {
    // Monday weeks, then Thursday from 24 Sept: the week from 21 Sept is cut short.
    const s = schedule(rule("2026-09-01", 1), rule("2026-09-24", 4));
    expect(ranges(logged(28), s)).toEqual(["1: 2026-09-07 2026-09-13", "2: 2026-09-14 2026-09-20", "3: 2026-09-21 2026-09-23", "4: 2026-09-24 2026-09-30", "5: 2026-10-01 2026-10-07"]);
  });

  it("makes one long week when the new day comes after the change", () => {
    // Monday weeks, then Thursday from Friday 18 Sept: the week from 14 Sept runs to the first Thursday under the new rule.
    const s = schedule(rule("2026-09-01", 1), rule("2026-09-18", 4));
    expect(ranges(logged(21), s)).toEqual(["1: 2026-09-07 2026-09-13", "2: 2026-09-14 2026-09-23", "3: 2026-09-24 2026-09-30"]);
  });

  it("changes boundary from its date on", () => {
    // From Monday 14 Sept the same Monday ends the week, so that day stays in the week before.
    const s = schedule(rule("2026-09-01", 1), rule("2026-09-14", 1, "ends"));
    expect(ranges(logged(22), s)).toEqual(["1: 2026-09-07 2026-09-14", "2: 2026-09-15 2026-09-21", "3: 2026-09-22 2026-09-28"]);
  });

  it("numbers weeks from the first dated week, counting empty ones, so a back-filled entry renumbers nothing", () => {
    const numbers = (days: TrackerDay[]) => buildWeeks(days, MONDAY).map((w) => [w.week, w.firstDate]);
    const before = [...week(1), ...week(2), ...week(3, { 0: { weightLb: 180 } })];
    const filled = [...week(1, { 2: { weightLb: 181 } }), ...week(2), ...week(3, { 0: { weightLb: 180 } })];
    expect(numbers(before)).toEqual([[1, "2026-09-07"], [2, "2026-09-14"], [3, "2026-09-21"]]);
    expect(numbers(filled)).toEqual(numbers(before));
  });

  it("is empty with no dated days", () => {
    expect(buildWeeks([], MONDAY)).toEqual([]);
  });

  it("does not merge two weeks when the row of the week's first day is missing", () => {
    const days = logged(14).filter((d) => d.date !== "2026-09-14");
    expect(ranges(days, MONDAY)).toEqual(["1: 2026-09-07 2026-09-13", "2: 2026-09-14 2026-09-20"]);
    expect(weeklySummaries(days, TARGETS, MONDAY)[1].weighIns).toBe(6);
  });

  it("does not merge across two missing rows, and ends the earlier week on the calendar", () => {
    const days = logged(14).filter((d) => d.date !== "2026-09-13" && d.date !== "2026-09-14");
    expect(ranges(days, MONDAY)).toEqual(["1: 2026-09-07 2026-09-13", "2: 2026-09-14 2026-09-20"]);
  });

  it("ends a tracker cut short on the calendar, not on its last row", () => {
    expect(ranges(logged(13), MONDAY)).toEqual(["1: 2026-09-07 2026-09-13", "2: 2026-09-14 2026-09-20"]);
    expect(ranges(logged(13), MONDAY_ENDS).at(-1)).toBe("3: 2026-09-15 2026-09-21");
  });

  it("uses the sheet's blocks and numbers with no schedule rule", () => {
    const days = [...week(1), ...week(2, { 2: { weightLb: 180 } })];
    expect(ranges(days, schedule())).toEqual(["1: 2026-09-07 2026-09-13", "2: 2026-09-14 2026-09-20"]);
  });

  it("does not depend on the order of the days", () => {
    expect(ranges(logged(14).reverse(), MONDAY)).toEqual(ranges(logged(14), MONDAY));
  });
});

describe("weeklySummaries", () => {
  it("averages a partly logged week over the entries it has", () => {
    const [w] = weeklySummaries(week(1, { 0: { weightLb: 180, steps: 8000 }, 3: { weightLb: 182, steps: 11000 } }), TARGETS, MONDAY);
    expect(w).toMatchObject({ week: 1, weighIns: 2, avgWeight: 181, avgSteps: 9500, stepsMet: true });
  });

  it("has no change in the first week, and a change and share after", () => {
    const [a, b] = weeklySummaries([...week(1, { 0: { weightLb: 200 } }), ...week(2, { 0: { weightLb: 198 } })], TARGETS, MONDAY);
    expect(a.change).toBeNull();
    expect(a.changeShare).toBeNull();
    expect(b.change).toBe(-2);
    expect(b.changeShare).toBeCloseTo(-0.01);
  });

  it("has no change when the week before has no average", () => {
    const rows = [...week(1, { 0: { weightLb: 200 } }), ...week(2), ...week(3, { 0: { weightLb: 198 } })];
    const summaries = weeklySummaries(rows, TARGETS, MONDAY);
    expect(summaries[1]).toMatchObject({ avgWeight: null, change: null });
    expect(summaries[2]).toMatchObject({ avgWeight: 198, change: null });
  });

  it("sums cardio and compares it with the target, counting 0 as an entry", () => {
    const [met, under, zero, none] = weeklySummaries(
      [...week(1, { 0: { cardioMin: 60 }, 1: { cardioMin: 60 } }), ...week(2, { 0: { cardioMin: 30 } }), ...week(3, { 0: { cardioMin: 0, steps: 0 } }), ...week(4)],
      TARGETS,
      MONDAY,
    );
    expect(met).toMatchObject({ cardioMin: 120, cardioVsTarget: 0, cardioMet: true });
    expect(under).toMatchObject({ cardioMin: 30, cardioVsTarget: -90, cardioMet: false });
    expect(zero).toMatchObject({ cardioMin: 0, cardioVsTarget: -120, cardioMet: false, avgSteps: 0, stepsMet: false });
    expect(none).toMatchObject({ cardioMin: null, cardioVsTarget: null, cardioMet: null, avgSteps: null, stepsMet: null });
  });

  it("takes each week's own targets when given them by week", () => {
    const rows = [...week(1, { 0: { steps: 9000, cardioMin: 60 } }), ...week(2, { 0: { steps: 9000, cardioMin: 60 } })];
    const byWeek = (n: number) => (n === 1 ? { stepGoal: 8000, cardioMinutes: 60 } : { stepGoal: 10000, cardioMinutes: 90 });
    const [first, second] = weeklySummaries(rows, byWeek, MONDAY);
    expect(first).toMatchObject({ stepGoal: 8000, stepsMet: true, cardioTarget: 60, cardioMet: true });
    expect(second).toMatchObject({ stepGoal: 10000, stepsMet: false, cardioTarget: 90, cardioMet: false });
  });

  it("leaves adherence blank with no targets", () => {
    const [w] = weeklySummaries(week(1, { 0: { cardioMin: 60, steps: 5000 } }), { cardioMinutes: null, stepGoal: null }, MONDAY);
    expect(w).toMatchObject({ cardioMin: 60, cardioVsTarget: null, cardioMet: null, stepsMet: null });
  });

  it("places a week at the midpoint of its real dates, rounded down", () => {
    const s = schedule(rule("2026-09-01", 1), rule("2026-09-24", 4));
    const [full, , short] = weeklySummaries(logged(28), TARGETS, s);
    expect(full.midDate).toBe("2026-09-10");
    expect(short.midDate).toBe("2026-09-22");
    // A 4-day range: its midpoint is between the 2nd and 3rd days.
    const [, , even] = weeklySummaries(logged(28), TARGETS, schedule(rule("2026-09-01", 1), rule("2026-09-25", 5)));
    expect(even).toMatchObject({ firstDate: "2026-09-21", lastDate: "2026-09-24", midDate: "2026-09-22" });
  });
});

describe("reviewedWeek", () => {
  const reviewed = (days: TrackerDay[], s: ClientSchedule, date: string) => reviewedWeek(weeklySummaries(days, TARGETS, s), date, s);
  const span = (w: { firstDate: string; lastDate: string } | null) => (w ? `${w.firstDate} ${w.lastDate}` : null);

  it("'starts': on the main day it gives the week that ended the day before", () => {
    expect(span(reviewed(logged(21), MONDAY, "2026-09-21"))).toBe("2026-09-14 2026-09-20");
  });

  it("'starts': a week is not reviewed on its own last day", () => {
    expect(span(reviewed(logged(21), MONDAY, "2026-09-20"))).toBe("2026-09-07 2026-09-13");
  });

  it("'ends': on the main day it gives the week ending that day", () => {
    expect(span(reviewed(logged(21), MONDAY_ENDS, "2026-09-21"))).toBe("2026-09-15 2026-09-21");
  });

  it("stays on the main-day weeks when a check-in moves later", () => {
    expect(span(reviewed(logged(28), MONDAY, "2026-09-23"))).toBe("2026-09-14 2026-09-20");
    expect(span(reviewed(logged(28), MONDAY_ENDS, "2026-09-23"))).toBe("2026-09-15 2026-09-21");
  });

  it("stays on the main-day weeks when a check-in moves earlier", () => {
    // Monday 21 Sept moved to Saturday 19 Sept: that week has not finished, or for 'ends' has not reached its day.
    expect(span(reviewed(logged(21), MONDAY, "2026-09-19"))).toBe("2026-09-07 2026-09-13");
    expect(span(reviewed(logged(21), MONDAY_ENDS, "2026-09-19"))).toBe("2026-09-08 2026-09-14");
  });

  it("gives an extra mid-week check-in the same week as the main one before it", () => {
    const extra = schedule(rule("2026-09-01", 1, "starts", [1, 4]));
    expect(span(reviewed(logged(21), extra, "2026-09-17"))).toBe("2026-09-07 2026-09-13");
  });

  it("'ends': an extra check-in reviews the last week ended, not a week of its own", () => {
    const extra = schedule(rule("2026-09-01", 1, "ends", [1, 4]));
    expect(span(reviewed(logged(21), extra, "2026-09-17"))).toBe("2026-09-08 2026-09-14");
  });

  it("judges by the rule in force on the check-in's date when the main day changed mid-history", () => {
    const s = schedule(rule("2026-09-01", 1), rule("2026-09-24", 4));
    expect(span(reviewed(logged(28), s, "2026-09-21"))).toBe("2026-09-14 2026-09-20");
    expect(span(reviewed(logged(28), s, "2026-09-24"))).toBe("2026-09-21 2026-09-23");
    expect(span(reviewed(logged(28), s, "2026-10-01"))).toBe("2026-09-24 2026-09-30");
  });

  it("uses the rule on the check-in's date when the boundary changed", () => {
    const s = schedule(rule("2026-09-01", 1), rule("2026-09-14", 1, "ends"));
    expect(span(reviewed(logged(14), s, "2026-09-13"))).toBeNull();
    expect(span(reviewed(logged(14), s, "2026-09-14"))).toBe("2026-09-07 2026-09-14");
  });

  it("'ends': a week cut short by the tracker is not finished before its check-in day", () => {
    // The rows stop on Saturday 19 Sept; the week still ends on Monday 21 Sept.
    expect(span(reviewed(logged(13), MONDAY_ENDS, "2026-09-19"))).toBe("2026-09-08 2026-09-14");
    expect(span(reviewed(logged(13), MONDAY_ENDS, "2026-09-21"))).toBe("2026-09-15 2026-09-21");
  });

  it("'starts': a week cut short by the tracker is not finished before its last calendar day", () => {
    expect(span(reviewed(logged(13), MONDAY, "2026-09-20"))).toBe("2026-09-07 2026-09-13");
    expect(span(reviewed(logged(13), MONDAY, "2026-09-21"))).toBe("2026-09-14 2026-09-20");
  });

  it("keeps a week for 14 days after it ended, and no longer", () => {
    expect(span(reviewed(logged(14), MONDAY, "2026-10-04"))).toBe("2026-09-14 2026-09-20");
    expect(reviewed(logged(14), MONDAY, "2026-10-05")).toBeNull();
  });

  it("shows no old week for a check-in long past the tracker's end", () => {
    expect(reviewed(logged(84), MONDAY, "2027-03-01")).toBeNull();
    expect(reviewed(logged(84), MONDAY_ENDS, "2027-03-01")).toBeNull();
  });

  it("uses the same limit with no schedule, by seven-day blocks", () => {
    expect(span(reviewed(logged(14), schedule(), "2026-10-04"))).toBe("2026-09-14 2026-09-20");
    expect(reviewed(logged(14), schedule(), "2026-10-05")).toBeNull();
    expect(span(reviewed(logged(13), schedule(), "2026-09-20"))).toBe("2026-09-07 2026-09-13");
  });

  it("is null before any week fits, and with no weeks", () => {
    expect(reviewed(logged(21), MONDAY, "2026-09-13")).toBeNull();
    expect(reviewed([], MONDAY, "2026-09-21")).toBeNull();
  });

  it("is null when the week it lands on has no entries", () => {
    const days = [...week(1, { 0: { weightLb: 200 } }), ...week(2)];
    expect(reviewed(days, MONDAY, "2026-09-21")).toBeNull();
  });

  it("treats a client with no schedule as check-in day starting the week", () => {
    expect(span(reviewed(logged(14), schedule(), "2026-09-14"))).toBe("2026-09-07 2026-09-13");
  });

  it("counts steps or cardio alone as data", () => {
    expect(reviewed(week(1, { 0: { steps: 9000 } }), MONDAY, "2026-09-14")?.week).toBe(1);
    expect(reviewed(week(1, { 0: { cardioMin: 0 } }), MONDAY, "2026-09-14")?.week).toBe(1);
  });
});

describe("planStartWeek", () => {
  const start = (days: TrackerDay[], s: ClientSchedule, date: string) => planStartWeek(buildWeeks(days, s), { date, week: 99 }, s);
  const reviewedNumber = (days: TrackerDay[], s: ClientSchedule, date: string) => reviewedWeek(weeklySummaries(days, TARGETS, s), date, s)?.week;

  it("'starts': a plan answering the Monday check-in starts the week after the one it reviews", () => {
    expect(reviewedNumber(logged(21), MONDAY, "2026-09-21")).toBe(2);
    expect(start(logged(21), MONDAY, "2026-09-21")).toBe(3);
  });

  it("'ends': a plan answering the Monday check-in starts the week after the one ending that day", () => {
    const reviewed = reviewedNumber(logged(21), MONDAY_ENDS, "2026-09-21");
    expect(reviewed).toBeDefined();
    expect(start(logged(21), MONDAY_ENDS, "2026-09-21")).toBe(reviewed! + 1);
  });

  it("depends on the check-in's date, not the save day, so a save on the check-in day or mid-week gives the same week", () => {
    // Saved on Monday 21 Sept or on Thursday 24 Sept, the plan answers the 21 Sept check-in: same input, same week.
    expect(start(logged(28), MONDAY, "2026-09-21")).toBe(3);
    expect(start(logged(28), MONDAY_ENDS, "2026-09-21")).toBe(reviewedNumber(logged(28), MONDAY_ENDS, "2026-09-21")! + 1);
    // A check-in that itself arrived mid-week, on Thursday, still reviews the week before.
    expect(start(logged(28), MONDAY, "2026-09-24")).toBe(3);
    expect(start(logged(28), MONDAY_ENDS, "2026-09-24")).toBe(reviewedNumber(logged(28), MONDAY_ENDS, "2026-09-21")! + 1);
  });

  it("counts an empty reviewed week", () => {
    const days = [...week(1, { 0: { weightLb: 200 } }), ...week(2)];
    expect(start(days, MONDAY, "2026-09-21")).toBe(3);
  });

  it("counts on in sevens past the tracker's end", () => {
    // Weeks 1 and 2 are stored; the 5 Oct check-in reviews 28 Sept - 4 Oct, week 4.
    expect(start(logged(14), MONDAY, "2026-10-05")).toBe(5);
    expect(start(logged(14), MONDAY, "2026-09-28")).toBe(4);
    expect(start(logged(14), MONDAY, "2026-09-21")).toBe(3);
  });

  it("is week 1 before any week has ended", () => {
    expect(start(logged(21), MONDAY, "2026-09-13")).toBe(1);
  });

  it("is null with no check-in, and the check-in's own week + 1 with no tracker weeks", () => {
    expect(planStartWeek(buildWeeks(logged(21), MONDAY), null, MONDAY)).toBeNull();
    expect(planStartWeek([], { date: "2026-09-21", week: 4 }, MONDAY)).toBe(5);
  });
});
