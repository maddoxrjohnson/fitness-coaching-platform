import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { shortDate, type WeekSummary } from "@/lib/sheets/tracker";
import WeekReviewed from "./WeekReviewed";

const WEEK: WeekSummary = {
  week: 3,
  firstDate: "2026-11-02",
  lastDate: "2026-11-08",
  midDate: "2026-11-05",
  weighIns: 5,
  avgWeight: 180,
  change: null,
  changeShare: null,
  avgSteps: null,
  stepGoal: null,
  stepsMet: null,
  cardioMin: null,
  cardioTarget: null,
  cardioVsTarget: null,
  cardioMet: null,
};

const range = `${shortDate(WEEK.firstDate)} to ${shortDate(WEEK.lastDate)}`;

describe("WeekReviewed", () => {
  it("leads the date range with the week number by default (the client page)", () => {
    expect(renderToStaticMarkup(<WeekReviewed week={WEEK} />)).toContain(`Week 3, ${range}</p>`);
  });
  it("shows only the date range when the page already titles the week (the check-in page)", () => {
    const html = renderToStaticMarkup(<WeekReviewed week={WEEK} showWeekNumber={false} />);
    expect(html).toContain(`>${range}</p>`);
    expect(html).not.toContain("Week 3");
  });
});
