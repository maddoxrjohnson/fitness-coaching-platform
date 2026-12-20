import { describe, expect, it } from "vitest";
import type { TrayItem } from "./tray";
import { trayDays } from "./tray-days";

const item = (id: string, sentAt: string, reason: string | null): TrayItem => ({ id, kind: "photo", sentAt: new Date(sentAt), timeFlag: null, text: "", sha256: null, viewWidth: null, viewHeight: null, problem: null, reason });
const days = (items: TrayItem[]) => trayDays(items, "America/New_York", (m) => m.id);

describe("trayDays", () => {
  it("groups by the client's day and says why", () => {
    expect(days([item("a", "2026-10-13T01:00:00Z", "off_day"), item("b", "2026-10-14T14:00:00Z", "questionnaire_without_photos"), item("c", "2026-10-19T14:00:00Z", null)])).toEqual([
      { date: "2026-10-12", label: "Monday, Oct 12, 2026", why: "Sent on a day that is not a check-in day", items: ["a"] },
      { date: "2026-10-14", label: "Wednesday, Oct 14, 2026", why: "Questionnaire with no photos that day", items: ["b"] },
      { date: "2026-10-19", label: "Monday, Oct 19, 2026", why: "Sent back from a check-in", items: ["c"] },
    ]);
  });

  it("names each reason on a mixed day, so one sent-back item does not relabel the rest", () => {
    const [day] = days([item("a", "2026-10-12T14:00:00Z", null), item("b", "2026-10-12T14:01:00Z", "questionnaire_without_photos")]);
    expect(day.why).toBe("Questionnaire with no photos that day or sent back from a check-in");
    expect(day.items).toEqual(["a", "b"]);
  });

  it("says when an item was sent before its day became a check-in day", () => {
    const [day] = days([item("a", "2026-10-13T13:00:00Z", "now_due"), item("b", "2026-10-13T13:01:00Z", "questionnaire_without_photos")]);
    expect(day.why).toBe("Sent before this day became a check-in day or questionnaire with no photos that day");
  });
});
