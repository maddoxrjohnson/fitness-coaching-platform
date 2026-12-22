import { describe, expect, it } from "vitest";
import {
  type ClientSchedule,
  type ScheduleException,
  type ScheduleRule,
  addMonths,
  cycleStatus,
  dayStatus,
  daysBetween,
  deadlineFor,
  isDueDate,
  isRealDate,
  isTimeZone,
  localDate,
  mainWeekdayOn,
  ruleOn,
  sheetWeeksDiffer,
  startOfDay,
  weekNumber,
  weekOneStart,
  zonedInstant,
} from "./schedule";

const rule = (effectiveFrom: string, days: number[], more: Partial<ScheduleRule> = {}): ScheduleRule => ({
  effectiveFrom,
  days,
  mainWeekday: days[0],
  perDay: 1,
  photoGapMinutes: 180,
  deadlineHour: 12,
  ...more,
});
const sched = (timezone: string, ...rules: ScheduleRule[]): ClientSchedule => ({ timezone, rules });

const ny = sched("America/New_York", rule("2026-01-05", [1])); // Mondays
const sydney = sched("Australia/Sydney", rule("2026-01-05", [1]));
const z = (iso: string) => new Date(iso);
/** How one check-in is judged on the day it was sent. */
const judged = (schedule: ClientSchedule, at: Date, exceptions: readonly ScheduleException[] = []) => {
  const date = localDate(at, schedule.timezone);
  if (!isDueDate(schedule, date, exceptions)) return "off_schedule";
  return dayStatus(schedule, date, at, [at], null, exceptions).late ? "late" : "on_time";
};

describe("zonedInstant / deadline (noon local, DST-correct)", () => {
  it("is 17:00Z in New York winter and 16:00Z in summer", () => {
    expect(zonedInstant("2026-03-02", 12, ny.timezone).toISOString()).toBe("2026-03-02T17:00:00.000Z");
    expect(zonedInstant("2026-03-09", 12, ny.timezone).toISOString()).toBe("2026-03-09T16:00:00.000Z");
  });
  it("handles the fall-back week", () => {
    expect(zonedInstant("2026-10-26", 12, ny.timezone).toISOString()).toBe("2026-10-26T16:00:00.000Z");
    expect(zonedInstant("2026-11-02", 12, ny.timezone).toISOString()).toBe("2026-11-02T17:00:00.000Z");
  });
  it("handles a zone ahead of UTC (Sydney AEDT is +11)", () => {
    expect(deadlineFor(sydney, "2026-03-09", []).toISOString()).toBe("2026-03-09T01:00:00.000Z");
  });
  it("is the clock jump when the hour is skipped, on either side of Greenwich", () => {
    // 8 Mar 2026: New York goes from 1:59 to 3:00. A 2 AM deadline is that moment, not 1 AM.
    expect(zonedInstant("2026-03-08", 2, ny.timezone).toISOString()).toBe("2026-03-08T07:00:00.000Z");
    expect(zonedInstant("2026-03-29", 2, "Europe/Berlin").toISOString()).toBe("2026-03-29T01:00:00.000Z");
    const nightly = sched("America/New_York", rule("2026-01-04", [0], { deadlineHour: 2 }));
    expect(judged(nightly, z("2026-03-08T06:30:00Z"))).toBe("on_time"); // 1:30 AM
    expect(judged(nightly, z("2026-03-08T07:01:00Z"))).toBe("late"); // 3:01 AM
  });
  it("uses the rule's own deadline hour", () => {
    const evening = sched("America/New_York", rule("2026-01-05", [1], { deadlineHour: 18 }));
    expect(deadlineFor(evening, "2026-03-09", []).toISOString()).toBe("2026-03-09T22:00:00.000Z");
  });
});

describe("addMonths", () => {
  it("adds calendar months, keeping to the month's last day", () => {
    expect(addMonths("2026-11-14", 3)).toBe("2027-02-14");
    expect(addMonths("2027-01-31", 1)).toBe("2027-02-28");
    expect(addMonths("2026-12-15", 1)).toBe("2027-01-15");
  });
});

describe("calendar dates and zones", () => {
  it("takes only a real date written as YYYY-MM-DD, with a four-digit year", () => {
    for (const d of ["2026-10-26", "2028-02-29"]) expect(isRealDate(d), d).toBe(true);
    for (const d of ["", "2026-02-31", "2027-02-29", "2026-13-01", "2026-1-1", "2026-10-26T00:00", "0026-10-26"]) expect(isRealDate(d), d).toBe(false);
  });

  it("counts days across a clock change, and weeks from the day week 1 began", () => {
    expect(daysBetween("2026-10-26", "2026-11-09")).toBe(14);
    expect(daysBetween("2026-11-09", "2026-10-26")).toBe(-14);
    expect(["2026-10-25", "2026-10-26", "2026-11-01", "2026-11-02"].map((d) => weekNumber("2026-10-26", d))).toEqual([1, 1, 1, 2]);
  });

  it("knows a time zone's name from other text", () => {
    expect(["America/New_York", "UTC"].map(isTimeZone)).toEqual([true, true]);
    expect(["", "Mars/Olympus"].map(isTimeZone)).toEqual([false, false]);
  });
});

describe("weekOneStart", () => {
  const stored = [{ date: "2026-10-19", week: 3 }, { date: "2026-10-12", week: 2 }];
  it("is the start date when there is one", () => {
    expect(weekOneStart("2026-09-07", stored, ["2026-08-31"])).toBe("2026-09-07");
  });
  it("without one, is the earliest of the new dates and the week 1 the stored weeks count from, which may have been removed", () => {
    expect(weekOneStart(null, stored, ["2026-10-26"])).toBe("2026-10-05");
    expect(weekOneStart(null, stored, ["2026-10-26", "2026-09-28"])).toBe("2026-09-28");
    expect(weekOneStart(null, [], ["2026-10-26"])).toBe("2026-10-26");
  });
});

describe("ruleOn", () => {
  const changed = sched("America/New_York", rule("2026-01-05", [1]), rule("2026-03-11", [4], { perDay: 2 }));
  it("picks the latest rule starting on or before the date", () => {
    expect(ruleOn(changed, "2026-03-10")?.days).toEqual([1]);
    expect(ruleOn(changed, "2026-03-11")?.days).toEqual([4]);
    expect(ruleOn(changed, "2026-12-31")?.perDay).toBe(2);
  });
  it("uses the first rule for dates before it", () => {
    expect(ruleOn(changed, "2025-06-01")?.days).toEqual([1]);
    expect(judged(changed, z("2025-12-29T15:00:00Z"))).toBe("on_time"); // a Monday before any rule
  });
  it("is null with no rules, and nothing is ever due", () => {
    const none = sched("America/New_York");
    expect(ruleOn(none, "2026-03-09")).toBeNull();
    expect(mainWeekdayOn(none, "2026-03-09")).toBeNull();
    expect(isDueDate(none, "2026-03-09", [])).toBe(false);
    expect(cycleStatus(none, z("2026-03-09T20:00:00Z"), []).state).toBe("none");
  });
  it("judges a check-in by the rule in force on its date", () => {
    expect(judged(changed, z("2026-03-09T15:00:00Z"))).toBe("on_time"); // Monday, before the change
    expect(judged(changed, z("2026-03-16T15:00:00Z"))).toBe("off_schedule"); // Monday, after
    expect(judged(changed, z("2026-03-12T15:00:00Z"))).toBe("on_time"); // Thursday, after
    expect(judged(changed, z("2026-03-05T15:00:00Z"))).toBe("off_schedule"); // Thursday, before
    expect(mainWeekdayOn(changed, "2026-03-10")).toBe(1);
    expect(mainWeekdayOn(changed, "2026-03-11")).toBe(4);
  });
});

describe("one check-in: on time, late or off-schedule", () => {
  it("on time before local noon on the due weekday", () => {
    expect(judged(ny, z("2026-03-09T15:59:00Z"))).toBe("on_time");
  });
  it("late after local noon on the due weekday", () => {
    expect(judged(ny, z("2026-03-09T16:01:00Z"))).toBe("late");
  });
  it("uses the client's local date, not UTC (Sydney Monday 01:00 is still Sunday UTC)", () => {
    const t = z("2026-03-08T14:00:00Z");
    expect(localDate(t, sydney.timezone)).toBe("2026-03-09");
    expect(judged(sydney, t)).toBe("on_time");
  });
  it("is off-schedule on any other day", () => {
    expect(judged(ny, z("2026-03-10T14:00:00Z"))).toBe("off_schedule");
  });
  it("honours an exception that moves the day, and stops treating the old day as due", () => {
    const ex = [{ originalDate: "2026-03-09", newDate: "2026-03-10" }];
    expect(judged(ny, z("2026-03-10T14:00:00Z"), ex)).toBe("on_time");
    expect(judged(ny, z("2026-03-09T14:00:00Z"), ex)).toBe("off_schedule");
  });
  it("honours a custom deadline hour on an exception", () => {
    const ex = [{ originalDate: "2026-03-09", newDate: "2026-03-09", deadlineHour: 18 }];
    expect(judged(ny, z("2026-03-09T20:00:00Z"), ex)).toBe("on_time"); // 16:00 local
  });
});

describe("multi-day and every-day schedules", () => {
  const tueFri = sched("America/New_York", rule("2026-01-06", [2, 5]));
  const daily = sched("America/New_York", rule("2026-01-05", [0, 1, 2, 3, 4, 5, 6]));
  it("makes every listed weekday due, and no other", () => {
    expect(["2026-03-09", "2026-03-10", "2026-03-11", "2026-03-12", "2026-03-13"].map((d) => isDueDate(tueFri, d, []))).toEqual([
      false,
      true,
      false,
      false,
      true,
    ]);
    for (let i = 8; i <= 14; i++) expect(isDueDate(daily, `2026-03-${String(i).padStart(2, "0")}`, [])).toBe(true);
  });
  it("runs a cycle from the previous check-in day", () => {
    const r = cycleStatus(tueFri, z("2026-03-13T13:00:00Z"), [z("2026-03-10T14:00:00Z")]); // Friday 09:00 EDT
    expect(r).toMatchObject({ state: "due", dueDate: "2026-03-13", previousDueDate: "2026-03-10" });
    expect(cycleStatus(daily, z("2026-03-13T13:00:00Z"), []).previousDueDate).toBe("2026-03-12");
  });
  it("moves one day of several with an exception, leaving the others due", () => {
    const ex = [{ originalDate: "2026-03-13", newDate: "2026-03-14" }]; // Friday to Saturday
    expect(isDueDate(tueFri, "2026-03-13", ex)).toBe(false);
    expect(isDueDate(tueFri, "2026-03-14", ex)).toBe(true);
    expect(isDueDate(tueFri, "2026-03-10", ex)).toBe(true);
    const r = cycleStatus(tueFri, z("2026-03-14T13:00:00Z"), [z("2026-03-10T14:00:00Z")], ex);
    expect(r).toMatchObject({ state: "due", dueDate: "2026-03-14", previousDueDate: "2026-03-10" });
  });
  it("prefers off_schedule_only over overdue when only a non-due day had a check-in", () => {
    const thu = z("2026-03-12T15:00:00Z");
    const after = z("2026-03-13T17:00:00Z"); // Friday 1 PM EDT
    const covered = z("2026-03-13T16:30:00Z");
    expect(cycleStatus(tueFri, after, [thu], [], covered).state).toBe("off_schedule_only");
    expect(cycleStatus(tueFri, after, [], [], covered).state).toBe("overdue");
  });
});

describe("dayStatus", () => {
  const mon = "2026-03-09"; // deadline 16:00Z, day ends 2026-03-10T04:00Z
  const before = z("2026-03-09T15:00:00Z");
  const after = z("2026-03-09T18:00:00Z");
  const dayOver = z("2026-03-10T04:00:00Z");

  it("is done when the expected count arrived, the first by the deadline", () => {
    expect(dayStatus(ny, mon, after, [before], null)).toMatchObject({ state: "done", count: 1, expected: 1, late: false });
  });
  it("is done_late when the first arrived after the deadline", () => {
    expect(dayStatus(ny, mon, after, [z("2026-03-09T17:00:00Z")], null)).toMatchObject({ state: "done_late", late: true });
  });
  it("is due before the deadline", () => {
    expect(dayStatus(ny, mon, before, [], null).state).toBe("due");
  });
  it("is missed only once an export covers the whole day", () => {
    expect(dayStatus(ny, mon, z("2026-03-11T12:00:00Z"), [], dayOver).state).toBe("missed");
  });
  it("is overdue when an export covers the deadline but not the whole day", () => {
    expect(dayStatus(ny, mon, after, [], z("2026-03-09T17:00:00Z")).state).toBe("overdue");
    expect(dayStatus(ny, mon, z("2026-03-11T12:00:00Z"), [], z("2026-03-10T03:59:00Z")).state).toBe("overdue");
  });
  it("is waiting_for_export past the deadline with no export covering it", () => {
    expect(dayStatus(ny, mon, after, [], null).state).toBe("waiting_for_export");
    expect(dayStatus(ny, mon, after, [], z("2026-03-09T15:59:00Z")).state).toBe("waiting_for_export");
  });

  describe("two check-ins a day", () => {
    const twice = sched("America/New_York", rule("2026-01-05", [1], { perDay: 2 }));
    const first = z("2026-03-09T13:00:00Z");
    it("is done with two, and keeps extras", () => {
      expect(dayStatus(twice, mon, after, [first, z("2026-03-09T17:00:00Z")], null)).toMatchObject({ state: "done", count: 2, expected: 2 });
      expect(dayStatus(twice, mon, after, [first, first, first], null)).toMatchObject({ state: "done", count: 3 });
    });
    it("is due with one before the deadline", () => {
      expect(dayStatus(twice, mon, before, [first], null).state).toBe("due");
    });
    it("waits for an export with one after the deadline, even when the deadline is covered", () => {
      expect(dayStatus(twice, mon, after, [first], null).state).toBe("waiting_for_export");
      expect(dayStatus(twice, mon, after, [first], z("2026-03-09T17:00:00Z")).state).toBe("waiting_for_export");
    });
    it("is incomplete with one once the whole day is covered", () => {
      expect(dayStatus(twice, mon, z("2026-03-11T12:00:00Z"), [first], dayOver)).toMatchObject({ state: "incomplete", count: 1, expected: 2 });
    });
  });

  it("ends a day at the clock jump when midnight does not exist (Santiago, 6 Sep 2026)", () => {
    const santiago = sched("America/Santiago", rule("2026-01-03", [6])); // Saturdays
    // 23:30 on Saturday 5 Sep at -04:00; the next day starts at 01:00 -03:00, i.e. 04:00Z.
    expect(startOfDay("2026-09-06", santiago.timezone).toISOString()).toBe("2026-09-06T04:00:00.000Z");
    const later = z("2026-09-07T12:00:00Z");
    expect(dayStatus(santiago, "2026-09-05", later, [], z("2026-09-06T03:30:00Z")).state).toBe("overdue");
    expect(dayStatus(santiago, "2026-09-05", later, [], z("2026-09-06T04:00:00Z")).state).toBe("missed");
    expect(startOfDay("2026-09-07", santiago.timezone).toISOString()).toBe("2026-09-07T03:00:00.000Z");
  });

  it("ends the fall-back day (New York, 1 Nov 2026, 25 hours) at local midnight", () => {
    const sundays = sched("America/New_York", rule("2026-01-04", [0]));
    expect(zonedInstant("2026-11-02", 0, sundays.timezone).toISOString()).toBe("2026-11-02T05:00:00.000Z");
    const later = z("2026-11-03T12:00:00Z");
    expect(dayStatus(sundays, "2026-11-01", later, [], z("2026-11-02T04:59:00Z")).state).toBe("overdue");
    expect(dayStatus(sundays, "2026-11-01", later, [], z("2026-11-02T05:00:00Z")).state).toBe("missed");
  });
});

describe("cycleStatus", () => {
  it("is due on the morning of the due date with nothing received", () => {
    const r = cycleStatus(ny, z("2026-03-09T13:00:00Z"), []); // 09:00 EDT
    expect(r).toMatchObject({ state: "due", dueDate: "2026-03-09", count: 0, expected: 1 });
  });
  it("after noon with nothing received: overdue once an export covers the deadline, missed once it covers the day", () => {
    expect(cycleStatus(ny, z("2026-03-09T16:30:00Z"), []).state).toBe("waiting_for_export");
    expect(cycleStatus(ny, z("2026-03-09T16:30:00Z"), [], [], z("2026-03-09T16:20:00Z")).state).toBe("overdue");
    expect(cycleStatus(ny, z("2026-03-12T16:30:00Z"), [], [], z("2026-03-12T16:20:00Z")).state).toBe("missed");
    expect(cycleStatus(ny, z("2026-03-12T16:30:00Z"), []).state).toBe("waiting_for_export");
  });
  it("starts a fresh cycle on the next due date", () => {
    const r = cycleStatus(ny, z("2026-03-16T13:00:00Z"), [z("2026-03-09T15:00:00Z")]);
    expect(r).toMatchObject({ state: "due", dueDate: "2026-03-16" });
  });
  it("is done when received on time, done_late when after noon", () => {
    expect(cycleStatus(ny, z("2026-03-09T20:00:00Z"), [z("2026-03-09T15:00:00Z")]).state).toBe("done");
    expect(cycleStatus(ny, z("2026-03-09T20:00:00Z"), [z("2026-03-09T17:00:00Z")]).state).toBe("done_late");
  });
  it("flags a check-in on a non-due day as off_schedule_only", () => {
    const r = cycleStatus(ny, z("2026-03-11T20:00:00Z"), [z("2026-03-10T15:00:00Z")]);
    expect(r.state).toBe("off_schedule_only");
  });
  it("counts an early check-in (the day before) toward the upcoming due date as off-schedule", () => {
    const r = cycleStatus(ny, z("2026-03-09T20:00:00Z"), [z("2026-03-08T15:00:00Z")]);
    expect(r.state).toBe("off_schedule_only");
  });
  it("with an exception moving Monday to Tuesday, Tuesday morning is due and Monday is not overdue", () => {
    const ex = [{ originalDate: "2026-03-16", newDate: "2026-03-17" }];
    expect(cycleStatus(ny, z("2026-03-16T20:00:00Z"), [z("2026-03-09T15:00:00Z")], ex).state).toBe("done");
    expect(cycleStatus(ny, z("2026-03-17T13:00:00Z"), [z("2026-03-09T15:00:00Z")], ex).state).toBe("due");
  });
});

describe("sheetWeeksDiffer", () => {
  // 2 Nov 2026 is a Monday.
  it("matches a start date on the main day when check-in day starts the week", () => {
    expect(sheetWeeksDiffer("2026-11-02", rule("2026-11-02", [1]))).toBe(false);
    expect(sheetWeeksDiffer("2026-11-03", rule("2026-11-02", [1]))).toBe(true);
  });
  it("matches a start date on the day after the main day when check-in day ends the week", () => {
    expect(sheetWeeksDiffer("2026-11-03", rule("2026-11-02", [1], { weekBoundary: "ends" }))).toBe(false);
    expect(sheetWeeksDiffer("2026-11-02", rule("2026-11-02", [1], { weekBoundary: "ends" }))).toBe(true);
  });
  it("wraps from Saturday to Sunday", () => {
    expect(sheetWeeksDiffer("2026-11-01", rule("2026-11-02", [6], { weekBoundary: "ends" }))).toBe(false);
  });
  it("says nothing without a start date or a rule", () => {
    expect(sheetWeeksDiffer(null, rule("2026-11-02", [1]))).toBe(false);
    expect(sheetWeeksDiffer("2026-11-03", null)).toBe(false);
  });
});
