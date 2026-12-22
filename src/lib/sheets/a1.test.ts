import { describe, expect, it } from "vitest";
import { coveredBy, inRange, quoted } from "./a1";

describe("inRange", () => {
  it("matches cells against ranges", () => {
    expect(inRange("I18", "I18:W69")).toBe(true);
    expect(inRange("F18", "I18:W69")).toBe(false);
    expect(inRange("O12", "L12:Q13")).toBe(true);
    expect(inRange("R12", "L12:Q13")).toBe(false);
    expect(inRange("AA5", "A1:Z9")).toBe(false);
  });
});

describe("coveredBy", () => {
  it("lists a block's cells row by row, without its first", () => {
    expect(coveredBy("Y9", "AA10")).toEqual(["Z9", "AA9", "Y10", "Z10", "AA10"]);
    expect(coveredBy("B5", "B5")).toEqual([]);
  });
});

describe("quoted", () => {
  it("doubles apostrophes in a tab name", () => {
    expect(quoted("Coach's Notes")).toBe("'Coach''s Notes'");
  });
});
