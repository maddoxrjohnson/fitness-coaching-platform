import { describe, expect, it } from "vitest";
import { formulaRefs, refsFoodMenu } from "./formula-refs";

const FM = "'Coach - Food Menu'";

describe("formula references", () => {
  it("reads cells, ranges, anchors, whole columns and rows, with or without a sheet", () => {
    const refs = formulaRefs(`=SUM(A1:B2)+$C$3+Coaching!D:D+'Daily Tracker'!5:5+${FM}!A2:A+'It''s'!z9`);
    expect(refs.map((r) => [r.sheet, r.range])).toEqual([
      [null, "A1:B2"],
      [null, "C3"],
      ["Coaching", "D:D"],
      ["Daily Tracker", "5:5"],
      ["Coach - Food Menu", "A2:A"],
      ["It's", "Z9"],
    ]);
  });
  it("reads a range whose end repeats the sheet as one range", () => {
    expect(formulaRefs("=SUM(Coaching!A17:Coaching!E70)").map((r) => [r.sheet, r.range])).toEqual([["Coaching", "A17:E70"]]);
    expect(formulaRefs("=SUM('Low Day'!$A$1:'Low Day'!B2)").map((r) => [r.sheet, r.range])).toEqual([["Low Day", "A1:B2"]]);
  });
  it("skips string literals and function names", () => {
    expect(formulaRefs(`=LOG10(A1)+ATAN2(1,2)+LEN("B2 and Coaching!C3")`).map((r) => r.range)).toEqual(["A1"]);
  });
  it("finds the Food Menu quoted, in any case, and inside INDIRECT text", () => {
    expect(refsFoodMenu("='coach - food menu'!A1")).toBe(true);
    expect(refsFoodMenu(`=INDIRECT("${FM}!A"&ROW())`)).toBe(true);
    expect(refsFoodMenu("=Coaching!A1")).toBe(false);
  });
});
