import { describe, expect, it } from "vitest";
import { fieldLabel, valueLabel } from "./labels";

describe("labels", () => {
  it("names fields in plain words", () => {
    expect(fieldLabel("targets.low.carbs")).toBe("Low day carbs");
    expect(fieldLabel("targets.refeed.intraCarbs")).toBe("Refeed day intra-workout carbs");
    expect(fieldLabel("rotation.thu.diet")).toBe("Thursday day type");
    expect(fieldLabel("rotation.mon.training")).toBe("Monday training");
    expect(fieldLabel("cardio.weeklyMinutes")).toBe("Cardio minutes per week");
  });
  it("uses the coach's own day names", () => {
    const names = { high: "Training day", low: "Rest day" };
    expect(fieldLabel("targets.high.protein", names)).toBe("Training day protein");
    expect(fieldLabel("meals.low.1.carb1.amount", names)).toBe("Rest day meal 2 Carb 1 amount");
    expect(fieldLabel("meals.high.0.protein2.food", names)).toBe("Training day meal 1 Protein 2 food");
    expect(valueLabel("rotation.mon.diet", "high", names)).toBe("Training day");
  });
  it("labels day settings and plan type", () => {
    expect(fieldLabel("days.high.name")).toBe("Name of high day");
    expect(fieldLabel("days.refeed.enabled", { refeed: "Medium day" })).toBe("Medium day shown");
    expect(fieldLabel("mode")).toBe("Plan type");
    expect(valueLabel("days.refeed.enabled", false)).toBe("hidden");
    expect(valueLabel("mode", "macros")).toBe("Macros only");
  });
  it("formats values with units, keeps food names as written, and shows empty as none", () => {
    expect(valueLabel("targets.low.carbs", 165)).toBe("165 g");
    expect(valueLabel("targets.high.sodiumMg", 3000)).toBe("3,000 mg");
    expect(valueLabel("cardio.stepGoal", 10000)).toBe("10,000 steps");
    expect(fieldLabel("cardio.notes")).toBe("Cardio notes");
    expect(valueLabel("cardio.notes", "zone 2 on the bike")).toBe("zone 2 on the bike");
    expect(valueLabel("rotation.thu.diet", "refeed")).toBe("Refeed day");
    expect(valueLabel("rotation.mon.training", "train")).toBe("Train");
    expect(valueLabel("meals.high.0.carb1.food", "White rice (cooked)")).toBe("White rice (cooked)");
    expect(valueLabel("meals.high.0.carb1.food", "")).toBe("none");
    expect(valueLabel("meals.high.0.carb1.amount", 150)).toBe("150");
  });
});

describe("added salt labels", () => {
  it("names the per-meal boxes", () => {
    expect(fieldLabel("meals.low.2.salt")).toBe("Low day meal 3 added salt (tsp)");
    expect(fieldLabel("meals.high.0.noSalt")).toBe("High day meal 1 added no salt (tsp)");
  });
});
