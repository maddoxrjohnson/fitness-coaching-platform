import { describe, expect, it } from "vitest";
import type { DietKey } from "@/lib/plan/types";
import { runHook } from "../test-hook";
import { useShownDays, useShownMeals } from "./use-shown";

describe("useShownMeals", () => {
  const meals = (...steps: { day?: DietKey; inUse: number; bad?: number[] }[]) =>
    runHook(steps, (s) => useShownMeals(s.day ?? "high", s.inUse, (i) => (s.bad ?? []).includes(i)));

  it("shows a meal past the count for its error, and keeps it once the error clears", () => {
    expect(meals({ inUse: 2 }, { inUse: 2, bad: [4] }, { inUse: 2 }, { inUse: 2, bad: [6] }, { inUse: 2 })).toEqual([
      [0, 1],
      [0, 1, 4],
      [0, 1, 4],
      [0, 1, 4, 6],
      [0, 1, 4, 6],
    ]);
  });

  it("lets it go when the coach changes day", () => {
    expect(meals({ inUse: 2, bad: [4] }, { day: "low", inUse: 1 }, { inUse: 2 })).toEqual([[0, 1, 4], [0], [0, 1]]);
  });

  it("lists it once when the count grows to hold it, as an ordinary meal from then on", () => {
    expect(meals({ inUse: 2, bad: [4] }, { inUse: 2 }, { inUse: 6 }, { inUse: 2 })).toEqual([[0, 1, 4], [0, 1, 4], [0, 1, 2, 3, 4, 5], [0, 1]]);
  });

  it("does the same with no meals in use, as in a macros-only plan", () => {
    expect(meals({ inUse: 0, bad: [2] }, { inUse: 0 }, { inUse: 3 }, { inUse: 0 })).toEqual([[2], [2], [0, 1, 2], []]);
  });
});

describe("useShownDays", () => {
  const thirdDay = (...steps: { on?: boolean; picked: DietKey; bad?: boolean }[]) =>
    runHook(steps, (s) => useShownDays(() => String(s.on ?? false), s.picked, (d) => d === "refeed" && (s.bad ?? false)).includes("refeed"));

  it("keeps a hidden third day shown for its error while it is the day picked", () => {
    expect(thirdDay({ picked: "high" }, { picked: "high", bad: true }, { picked: "refeed", bad: true }, { picked: "refeed" }, { picked: "high" }, { picked: "refeed" })).toEqual([
      false,
      true,
      true,
      true,
      false,
      false,
    ]);
  });

  it("lets a third day that was on go when the coach hides it, picked or not", () => {
    expect(thirdDay({ on: true, picked: "refeed" }, { picked: "refeed" })).toEqual([true, false]);
  });
});
