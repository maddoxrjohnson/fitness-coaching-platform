import { describe, expect, it } from "vitest";
import { parseExport } from "./export-parse";
import { type SortInput, sameName, sortExport, sourceFingerprint, splitCaptionQuestionnaires } from "./export-sort";
import type { ClientSchedule, ScheduleRule } from "./schedule";

// Fake chat only. Phone in New York, client in Chicago (one hour behind). 26 Oct and 2 Nov 2026 are Mondays.
const rule = (effectiveFrom: string, days: number[], more: Partial<ScheduleRule> = {}): ScheduleRule => ({
  effectiveFrom,
  days,
  mainWeekday: days[0],
  perDay: 1,
  photoGapMinutes: 180,
  deadlineHour: 12,
  ...more,
});
const mondays: ClientSchedule = { timezone: "America/Chicago", rules: [rule("2026-01-05", [1])] };

const photo = (date: string, time: string, n: number, who = "Jordan Test") => {
  const [m, d, y] = date.split("/");
  return `[${date}, ${time}] ${who}: <attached: ${String(n).padStart(8, "0")}-PHOTO-20${y}-${m}-${d}.jpg>`;
};
const text = (date: string, time: string, body: string, who = "Jordan Test") => `[${date}, ${time}] ${who}: ${body}`;
const QUESTIONNAIRE = "Weekly check-in\nWeight: 180\nSleep: 7";

function run(lines: string[], more: Partial<SortInput> = {}) {
  return sortExport({
    export: parseExport(lines.join("\n"), { phoneTimeZone: "America/New_York" }),
    clientName: "Jordan Test",
    coachNames: ["Coach Demo"],
    schedule: mondays,
    exceptions: [],
    isQuestionnaire: (t) => t.startsWith("Weekly check-in"),
    ...more,
  });
}

describe("sortExport: check-ins", () => {
  it("groups photos on a due day and splits at gaps longer than the photo gap", () => {
    const r = run([
      photo("10/26/26", "9:00:00 AM", 1),
      photo("10/26/26", "9:01:00 AM", 2),
      photo("10/26/26", "12:01:00 PM", 3), // exactly 3 h after the last: same check-in
      photo("10/26/26", "3:02:00 PM", 4), // 3 h 1 min: a new one
      photo("10/26/26", "3:03:00 PM", 5),
    ]);
    expect(r.checkins.map((c) => [c.date, c.photos.map((p) => p.line)])).toEqual([
      ["2026-10-26", [1, 2, 3]],
      ["2026-10-26", [4, 5]],
    ]);
    expect(r.checkins[0].key).toBe(r.checkins[0].photos[0].fingerprint);
    expect(r.tray).toEqual([]);
    expect(r.review).toEqual([]);
  });

  it("judges the day in the client's zone, not the phone's", () => {
    // 12:30 AM Tuesday in New York is 11:30 PM Monday in Chicago.
    const r = run([photo("10/27/26", "12:30:00 AM", 1), photo("10/26/26", "12:30:00 AM", 2)].reverse());
    expect(r.checkins.map((c) => c.date)).toEqual(["2026-10-26"]);
    expect(r.tray.map((t) => [t.date, t.reason])).toEqual([["2026-10-25", "off_day"]]);
  });

  it("does not join photos across midnight", () => {
    const daily: ClientSchedule = { timezone: "America/Chicago", rules: [rule("2026-01-05", [0, 1, 2, 3, 4, 5, 6])] };
    const r = run([photo("10/27/26", "12:50:00 AM", 1), photo("10/27/26", "1:10:00 AM", 2)], { schedule: daily });
    expect(r.checkins.map((c) => c.date)).toEqual(["2026-10-26", "2026-10-27"]);
  });

  it("uses the photo gap of the rule in force that day", () => {
    const schedule: ClientSchedule = {
      timezone: "America/Chicago",
      rules: [rule("2026-01-05", [1]), rule("2026-11-02", [1], { photoGapMinutes: 30 })],
    };
    const r = run(
      [
        photo("10/26/26", "9:00:00 AM", 1),
        photo("10/26/26", "10:00:00 AM", 2),
        photo("11/2/26", "9:00:00 AM", 3),
        photo("11/2/26", "10:00:00 AM", 4),
      ],
      { schedule },
    );
    expect(r.checkins.map((c) => c.photos.length)).toEqual([2, 1, 1]);
  });

  it("follows a moved check-in day", () => {
    const r = run([photo("10/26/26", "9:00:00 AM", 1), photo("10/27/26", "9:00:00 AM", 2)], {
      exceptions: [{ originalDate: "2026-10-26", newDate: "2026-10-27" }],
    });
    expect(r.checkins.map((c) => c.date)).toEqual(["2026-10-27"]);
    expect(r.tray.map((t) => t.date)).toEqual(["2026-10-26"]);
  });

  it("ignores the coach's photos, videos, and other messages", () => {
    const r = run([
      photo("10/26/26", "9:00:00 AM", 1, "Coach Demo"),
      `[10/26/26, 9:01:00 AM] Jordan Test: <attached: 00000002-VIDEO-2026-10-26-09-01-00.mp4>`,
      text("10/26/26", "9:02:00 AM", "morning!"),
    ]);
    expect(r.checkins).toEqual([]);
    expect(r.tray).toEqual([]);
  });
});

describe("sortExport: questionnaires", () => {
  it("join the nearest check-in that day", () => {
    const r = run([
      photo("10/26/26", "9:00:00 AM", 1),
      text("10/26/26", "9:20:00 AM", QUESTIONNAIRE),
      photo("10/26/26", "3:00:00 PM", 2),
      text("10/26/26", "2:00:00 PM", QUESTIONNAIRE), // nearer the 3 PM check-in
    ]);
    expect(r.checkins.map((c) => c.questionnaires.map((q) => q.line))).toEqual([[2], [6]]);
  });

  it("go to the tray on a day without photos or an off day", () => {
    const r = run([text("10/26/26", "9:20:00 AM", QUESTIONNAIRE), text("10/28/26", "9:20:00 AM", QUESTIONNAIRE)]);
    expect(r.tray.map((t) => [t.date, t.reason])).toEqual([
      ["2026-10-26", "questionnaire_without_photos"],
      ["2026-10-28", "off_day"],
    ]);
    expect(r.review).toEqual([{ kind: "tray", count: 2 }]);
  });

  it("are never matched from a photo caption or an empty message", () => {
    let calls = 0;
    run([`[10/26/26, 9:00:00 AM] Jordan Test: <attached: 00000001-PHOTO-2026-10-26.jpg>`, text("10/26/26", "9:01:00 AM", "")], {
      isQuestionnaire: () => {
        calls++;
        return true;
      },
    });
    expect(calls).toBe(0);
  });
});

describe("splitCaptionQuestionnaires", () => {
  const isQ = (t: string) => t.startsWith("Weekly check-in");
  const parse = (lines: string[]) => parseExport(lines.join("\n"), { phoneTimeZone: "America/New_York" });
  const split = (lines: string[], name = "Jordan Test") => splitCaptionQuestionnaires(parse(lines), name, isQ);
  const captioned = (date: string, time: string, n: number) => `${photo(date, time, n)}\n${QUESTIONNAIRE}`;

  it("adds a plain-text copy straight after the photo, which is left as it was", () => {
    const lines = [captioned("10/26/26", "9:00:00 AM", 1), photo("10/26/26", "9:01:00 AM", 2)];
    const before = parse(lines).messages;
    const after = split(lines).messages;
    expect(after).toHaveLength(3);
    expect(after[0]).toEqual(before[0]);
    expect(after[2]).toEqual(before[1]);
    expect(after[1]).toEqual({ ...before[0], attachment: null, mediaOmitted: null, fingerprint: expect.any(String) });
    expect(after[1].text).toBe(QUESTIONNAIRE);
  });

  it("gives the copy a fingerprint that is stable, is no parser fingerprint and leads back to the photo", () => {
    const lines = [captioned("10/26/26", "9:00:00 AM", 1)];
    const [p, c] = split(lines).messages;
    expect(split(lines).messages[1].fingerprint).toBe(c.fingerprint);
    expect(p.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(c.fingerprint).not.toMatch(/^[0-9a-f]+$/);
    expect(sourceFingerprint(c.fingerprint)).toBe(p.fingerprint);
    expect(sourceFingerprint(p.fingerprint)).toBe(p.fingerprint);
  });

  it("leaves alone short captions, blank ones, other senders and other media", () => {
    const lines = [
      `${photo("10/26/26", "9:00:00 AM", 1)}\nFront pose`,
      photo("10/26/26", "9:01:00 AM", 2),
      `${photo("10/26/26", "9:02:00 AM", 3, "Coach Demo")}\n${QUESTIONNAIRE}`,
      `[10/26/26, 9:03:00 AM] Jordan Test: <attached: 00000004-VIDEO-2026-10-26.mp4>\n${QUESTIONNAIRE}`,
    ];
    expect(split(lines).messages).toEqual(parse(lines).messages);
    expect(split([captioned("10/26/26", "9:00:00 AM", 1)], "Someone Else").messages).toHaveLength(1);
  });

  it("always makes a copy already stored, even of a blank or non-matching caption, and the sorter leaves it out", () => {
    const [{ fingerprint }] = parse([photo("10/26/26", "9:00:00 AM", 1)]).messages;
    const stored = new Set([`${fingerprint}:questionnaire`]);
    for (const lines of [[photo("10/26/26", "9:00:00 AM", 1)], [`${photo("10/26/26", "9:00:00 AM", 1)}\nFront pose`]]) {
      const parsed = splitCaptionQuestionnaires(parse(lines), "Jordan Test", isQ, stored);
      expect(parsed.messages.map((m) => m.attachment?.kind ?? null)).toEqual(["photo", null]);
      const r = sortExport({ export: parsed, clientName: "Jordan Test", coachNames: [], schedule: mondays, exceptions: [], isQuestionnaire: isQ });
      expect(r.checkins[0].questionnaires).toEqual([]);
      expect(r.tray).toEqual([]);
    }
    const coach = [photo("10/26/26", "9:00:00 AM", 1, "Coach Demo")];
    expect(splitCaptionQuestionnaires(parse(coach), "Jordan Test", isQ, stored).messages).toHaveLength(1);
  });

  it("sorts on a due day as one photo and one questionnaire of the same check-in", () => {
    const r = sortExport({
      export: split([captioned("10/26/26", "9:00:00 AM", 1), photo("10/26/26", "9:01:00 AM", 2)]),
      clientName: "Jordan Test",
      coachNames: ["Coach Demo"],
      schedule: mondays,
      exceptions: [],
      isQuestionnaire: isQ,
    });
    expect(r.checkins).toHaveLength(1);
    expect(r.checkins[0].photos.map((p) => p.line)).toEqual([1, 5]);
    expect(r.checkins[0].questionnaires.map((q) => [q.line, q.attachment])).toEqual([[1, null]]);
    expect(r.checkins[0].key).toBe(r.checkins[0].photos[0].fingerprint);
    expect(r.tray).toEqual([]);
  });

  it("sends an off-day pair to the tray and lists its doubtful time once", () => {
    const r = sortExport({
      export: split([captioned("11/1/26", "1:10:00 AM", 1)]), // repeated hour in New York, a Sunday
      clientName: "Jordan Test",
      coachNames: [],
      schedule: mondays,
      exceptions: [],
      isQuestionnaire: isQ,
    });
    expect(r.tray.map((t) => [t.reason, t.message.attachment?.kind ?? null])).toEqual([
      ["off_day", "photo"],
      ["off_day", null],
    ]);
    expect(r.review).toEqual([
      { kind: "tray", count: 2 },
      { kind: "uncertain_time", line: 1, wallTime: "2026-11-01T01:10:00", flag: "repeated_hour" },
    ]);
  });
});

describe("sortExport: review", () => {
  it("stops when the client's WhatsApp name is not in the chat", () => {
    const r = run([photo("10/26/26", "9:00:00 AM", 1, "Someone Else")]);
    expect(r.checkins).toEqual([]);
    expect(r.review).toEqual([{ kind: "client_not_found", name: "Jordan Test", senders: ["Someone Else"] }]);
  });

  it("matches the name loosely in case and spacing only", () => {
    expect(sameName(" jordan  TEST", "Jordan Test")).toBe(true);
    expect(sameName("Jordan T", "Jordan Test")).toBe(false);
  });

  it("flags unknown senders, omitted photos, a missing schedule and doubtful times", () => {
    const r = run(
      [
        text("10/26/26", "9:00:00 AM", "hi", "+1 (555) 010-0000"),
        `[10/26/26, 9:01:00 AM] Jordan Test: image omitted`,
        photo("11/1/26", "1:10:00 AM", 2), // repeated hour in New York, kept (tray)
        text("11/1/26", "1:20:00 AM", "not kept"),
      ],
      { schedule: { timezone: "America/Chicago", rules: [] } },
    );
    expect(r.review).toEqual([
      { kind: "unknown_sender", name: "+1 (555) 010-0000" },
      { kind: "no_schedule" },
      { kind: "media_omitted", count: 1 },
      { kind: "tray", count: 1 },
      { kind: "uncertain_time", line: 3, wallTime: "2026-11-01T01:10:00", flag: "repeated_hour" },
    ]);
  });

  it("reports the last message time for export coverage", () => {
    const r = run([photo("10/26/26", "9:00:00 AM", 1), text("10/26/26", "9:05:00 AM", "bye", "Coach Demo")]);
    expect(r.lastMessageAt?.toISOString()).toBe("2026-10-26T13:05:00.000Z");
    expect(r.coveredUntil?.toISOString()).toBe("2026-10-26T13:05:00.000Z");
  });

  it("claims no coverage when the client is missing or media was left out", () => {
    expect(run([text("10/26/26", "9:00:00 AM", "hi", "Someone Else")]).coveredUntil).toBeNull();
    expect(run([`[10/26/26, 9:00:00 AM] Jordan Test: image omitted`]).coveredUntil).toBeNull();
  });

  it("counts Android's omitted media, which does not say its kind", () => {
    const r = sortExport({
      export: parseExport("10/26/26, 9:00 AM - Jordan Test: <Media omitted>", { phoneTimeZone: "America/New_York" }),
      clientName: "Jordan Test",
      coachNames: [],
      schedule: mondays,
      exceptions: [],
      isQuestionnaire: () => false,
    });
    expect(r.review).toEqual([{ kind: "media_omitted", count: 1 }]);
    expect(r.coveredUntil).toBeNull();
  });

  it("tells the coach about a client message too long to read", () => {
    const long = "a".repeat(20_001);
    const r = sortExport({
      export: parseExport(`[10/26/26, 9:00:00 AM] Jordan Test: ${long}\n[10/26/26, 9:01:00 AM] Jordan Test: short`, { phoneTimeZone: "America/New_York" }),
      clientName: "Jordan Test",
      coachNames: [],
      schedule: mondays,
      exceptions: [],
      isQuestionnaire: () => false,
    });
    expect(r.review).toContainEqual({ kind: "long_messages", count: 1 });
  });

  it("flags skipped-hour times and doubtful lines", () => {
    const r = run([photo("3/8/26", "2:30:00 AM", 1), "[13/13/26, 9:00:00 AM] X: pasted"]);
    expect(r.review).toEqual([
      { kind: "doubtful_lines", lines: [2] },
      { kind: "tray", count: 1 },
      { kind: "uncertain_time", line: 1, wallTime: "2026-03-08T02:30:00", flag: "skipped_hour" },
    ]);
  });
});
