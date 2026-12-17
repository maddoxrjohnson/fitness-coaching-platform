import { describe, expect, it } from "vitest";
import type { ClientSchedule } from "../checkins/schedule";
import { type DisplayStatus, clientStatus, describeStatus, statusRank } from "./status";

const z = (s: string) => new Date(s);
const ny: ClientSchedule = { timezone: "America/New_York", rules: [{ effectiveFrom: "2026-01-05", days: [1], mainWeekday: 1, perDay: 1, photoGapMinutes: 180, deadlineHour: 12 }] };
const now = z("2026-10-26T18:10:00Z"); // Monday 2:10 PM EDT
const covered = z("2026-10-26T18:05:00Z"); // an export up to just before now
const dayCovered = z("2026-10-27T04:00:00Z"); // the whole of Monday

describe("clientStatus", () => {
  it("is overdue after noon with nothing received once an export covers the deadline", () => {
    expect(clientStatus(ny, now, [], [], covered).display).toBe("overdue");
  });
  it("waits for an export after noon when none covers the deadline", () => {
    expect(clientStatus(ny, now, []).display).toBe("waiting");
  });
  it("is missed once an export covers the whole day", () => {
    expect(clientStatus(ny, z("2026-10-27T14:00:00Z"), [], [], dayCovered).display).toBe("missed");
  });
  it("is incomplete with fewer than expected once the day is covered, reviewed or not", () => {
    const twice: ClientSchedule = { ...ny, rules: [{ ...ny.rules[0], perDay: 2 }] };
    const at = z("2026-10-26T13:00:00Z");
    const later = z("2026-10-27T14:00:00Z");
    expect(clientStatus(twice, later, [{ receivedAt: at, reviewedAt: null }], [], dayCovered)).toMatchObject({ display: "incomplete", count: 1, expected: 2 });
    expect(clientStatus(twice, later, [{ receivedAt: at, reviewedAt: later }], [], dayCovered).display).toBe("incomplete");
    expect(clientStatus(twice, later, [{ receivedAt: at, reviewedAt: later }], [], covered).display).toBe("waiting");
  });
  it("shows a partial day's unreviewed check-in as to_review while due or waiting", () => {
    const twice: ClientSchedule = { ...ny, rules: [{ ...ny.rules[0], perDay: 2 }] };
    const at = { receivedAt: z("2026-10-26T13:00:00Z"), reviewedAt: null };
    expect(clientStatus(twice, z("2026-10-26T14:00:00Z"), [at])).toMatchObject({ display: "to_review", count: 1 });
    expect(clientStatus(twice, now, [at]).display).toBe("to_review");
    expect(clientStatus(twice, now, [{ ...at, reviewedAt: now }]).display).toBe("waiting");
  });
  it("is no_schedule for a client without a schedule, and does not need attention", () => {
    const none: ClientSchedule = { timezone: "America/New_York", rules: [] };
    const s = clientStatus(none, now, []);
    expect(s).toMatchObject({ display: "no_schedule", needsAttention: false });
    expect(describeStatus(s, none, now, null)).toBe("");
  });
  it("is to_review when received on time and unreviewed, done once reviewed", () => {
    const at = z("2026-10-26T13:00:00Z");
    expect(clientStatus(ny, now, [{ receivedAt: at, reviewedAt: null }]).display).toBe("to_review");
    expect(clientStatus(ny, now, [{ receivedAt: at, reviewedAt: z("2026-10-26T17:00:00Z") }]).display).toBe("done");
  });
  it("flags an off-schedule check-in until reviewed", () => {
    const sun = z("2026-10-25T22:00:00Z");
    expect(clientStatus(ny, now, [{ receivedAt: sun, reviewedAt: null }], [], covered).display).toBe("off_schedule");
    expect(clientStatus(ny, now, [{ receivedAt: sun, reviewedAt: z("2026-10-26T14:00:00Z") }], [], covered).display).toBe("done");
  });
  it("is due before the deadline on the due day", () => {
    expect(clientStatus(ny, z("2026-10-26T14:00:00Z"), []).display).toBe("due");
  });
  it("marks only missed, overdue, incomplete and to_review as needing attention", () => {
    expect(clientStatus(ny, now, [], [], covered).needsAttention).toBe(true);
    expect(clientStatus(ny, z("2026-10-27T14:00:00Z"), [], [], dayCovered).needsAttention).toBe(true);
    expect(clientStatus(ny, now, []).needsAttention).toBe(false);
    expect(clientStatus(ny, z("2026-10-26T14:00:00Z"), []).needsAttention).toBe(false);
  });
  it("ranks missed first and done last", () => {
    const order: DisplayStatus[] = ["missed", "overdue", "incomplete", "to_review", "waiting", "off_schedule", "no_schedule", "due", "done"];
    expect([...order].reverse().sort((a, b) => statusRank(a) - statusRank(b))).toEqual(order);
  });
});

describe("describeStatus", () => {
  it("describes overdue, to review and due in the client's own time", () => {
    const over = clientStatus(ny, now, [], [], covered);
    expect(describeStatus(over, ny, now, null)).toBe("Due at noon, 2 h 10 min ago");
    const at = { receivedAt: z("2026-10-26T13:42:00Z"), reviewedAt: null };
    const review = clientStatus(ny, now, [at]);
    expect(describeStatus(review, ny, now, at)).toBe("Sent 9:42 AM");
    const early = z("2026-10-26T14:00:00Z");
    expect(describeStatus(clientStatus(ny, early, []), ny, early, null)).toBe("Due Monday noon, in 2 h");
  });
  it("names a deadline that is not noon by its time", () => {
    const evening: ClientSchedule = { ...ny, rules: [{ ...ny.rules[0], deadlineHour: 18 }] };
    const later = z("2026-10-26T23:00:00Z");
    expect(describeStatus(clientStatus(evening, later, [], [], later), evening, later, null)).toBe("Due at 6:00 PM, 1 h ago");
  });
  it("describes missed, incomplete and waiting", () => {
    const later = z("2026-10-27T14:00:00Z");
    expect(describeStatus(clientStatus(ny, later, [], [], dayCovered), ny, later, null)).toBe("Missed Monday's check-in");
    const twice: ClientSchedule = { ...ny, rules: [{ ...ny.rules[0], perDay: 2 }] };
    const at = { receivedAt: z("2026-10-26T13:00:00Z"), reviewedAt: null };
    expect(describeStatus(clientStatus(twice, later, [at], [], dayCovered), twice, later, at)).toBe("1 of 2 check-ins on Monday");
    expect(describeStatus(clientStatus(ny, now, []), ny, now, null)).toBe("Waiting for an export covering Monday");
  });
});

describe("earlier due days in the last week", () => {
  const rule = ny.rules[0];
  const at = (iso: string) => ({ receivedAt: z(iso), reviewedAt: z(iso) });

  it("keeps a covered, incomplete Monday on a daily schedule in view on Tuesday morning", () => {
    const daily: ClientSchedule = { ...ny, rules: [{ ...rule, days: [0, 1, 2, 3, 4, 5, 6], perDay: 2 }] };
    // Two check-ins on each of Wed 21 to Sun 25 Oct, one on Monday 26.
    const done = ["21", "22", "23", "24", "25"].flatMap((d) => [at(`2026-10-${d}T13:00:00Z`), at(`2026-10-${d}T15:00:00Z`)]);
    const tue = z("2026-10-27T13:00:00Z"); // 09:00 EDT
    const s = clientStatus(daily, tue, [...done, at("2026-10-26T13:00:00Z")], [], z("2026-10-27T05:00:00Z"));
    expect(s).toMatchObject({ display: "incomplete", dueDate: "2026-10-27", count: 0, earlierDay: { date: "2026-10-26", count: 1, expected: 2 }, needsAttention: true });
    expect(describeStatus(s, daily, tue, null)).toBe("1 of 2 check-ins on Monday");
  });

  it("counts several missed days on a daily schedule", () => {
    const daily: ClientSchedule = { ...ny, rules: [{ ...rule, days: [0, 1, 2, 3, 4, 5, 6] }] };
    const done = ["21", "22", "23", "24"].map((d) => at(`2026-10-${d}T13:00:00Z`));
    const tue = z("2026-10-27T13:00:00Z");
    const s = clientStatus(daily, tue, done, [], z("2026-10-27T05:00:00Z"));
    expect(s).toMatchObject({ display: "missed", sameDays: 2 });
    expect(describeStatus(s, daily, tue, null)).toBe("2 missed this week");
  });

  it("keeps a missed Tuesday in view on Friday morning of a Tuesday and Friday schedule", () => {
    const tueFri: ClientSchedule = { ...ny, rules: [{ ...rule, days: [2, 5], mainWeekday: 2 }] };
    const fri = z("2026-10-30T13:00:00Z"); // 09:00 EDT
    const s = clientStatus(tueFri, fri, [at("2026-10-23T13:00:00Z")], [], z("2026-10-30T12:00:00Z"));
    expect(s).toMatchObject({ display: "missed", dueDate: "2026-10-30", earlierDay: { date: "2026-10-27" }, sameDays: 1 });
    expect(describeStatus(s, tueFri, fri, null)).toBe("Missed Tuesday's check-in");
  });

  it("does not count days before a new daily client's schedule began", () => {
    const daily: ClientSchedule = { ...ny, rules: [{ ...rule, effectiveFrom: "2026-10-27", days: [0, 1, 2, 3, 4, 5, 6] }] };
    const tue = z("2026-10-27T13:00:00Z"); // 09:00 EDT on the schedule's first day
    const s = clientStatus(daily, tue, [{ receivedAt: z("2026-10-27T12:00:00Z"), reviewedAt: null }], [], z("2026-10-27T12:30:00Z"));
    expect(s).toMatchObject({ display: "to_review", earlierDay: null, sameDays: 0 });
    const none = clientStatus(daily, tue, [], [], null);
    expect(none).toMatchObject({ display: "due", earlierDay: null });
  });

  it("shows an unreviewed check-in from a day still waiting for an export as to review", () => {
    const daily: ClientSchedule = { ...ny, rules: [{ ...rule, days: [0, 1, 2, 3, 4, 5, 6], perDay: 2, effectiveFrom: "2026-10-26" }] };
    const tue = z("2026-10-27T13:00:00Z"); // 09:00 EDT, no export yet
    const s = clientStatus(daily, tue, [{ receivedAt: z("2026-10-26T13:00:00Z"), reviewedAt: null }], [], null);
    expect(s).toMatchObject({ display: "to_review", needsAttention: true });
  });

  it("does not carry last week's missed day into a weekly client's new week", () => {
    const mon = z("2026-10-26T13:00:00Z"); // 09:00 EDT
    const s = clientStatus(ny, mon, [at("2026-10-12T13:00:00Z")], [], z("2026-10-26T12:00:00Z"));
    expect(s).toMatchObject({ display: "due", earlierDay: null });
  });
});
