import { describe, expect, it } from "vitest";
import { validateImportSettings } from "./import-settings";
import { validateScheduleRule } from "./schedule-store";
import { formatPhotoGap } from "./schedule-labels";
import { validateTemplate } from "./questionnaire-template";
import { cleanWhatsappName, parseImportSettingsForm, parsePhotoGap, parseScheduleForm, parseTemplateForm } from "./settings-forms";

const form = (entries: [string, string][]) => {
  const f = new FormData();
  for (const [k, v] of entries) f.append(k, v);
  return f;
};

describe("parsePhotoGap", () => {
  it("reads minutes and hours", () => {
    expect(parsePhotoGap("180")).toBe("180");
    expect(parsePhotoGap(" 45m ")).toBe("45");
    expect(parsePhotoGap("45 min")).toBe("45");
    expect(parsePhotoGap("3h")).toBe("180");
    expect(parsePhotoGap("3 hours")).toBe("180");
    expect(parsePhotoGap("2.5h")).toBe("150");
    expect(parsePhotoGap("2h 30m")).toBe("150");
    expect(parsePhotoGap("2:30")).toBe("150");
  });
  it("leaves anything else for the validator to reject", () => {
    expect(parsePhotoGap("soon")).toBe("soon");
    expect(parsePhotoGap("")).toBe("");
    expect(parsePhotoGap("2:75")).toBe("2:75");
  });
  it("round-trips what formatPhotoGap shows", () => {
    for (const m of [15, 45, 60, 150, 180, 720]) expect(parsePhotoGap(formatPhotoGap(m))).toBe(String(m));
    expect(formatPhotoGap(180)).toBe("3h");
    expect(formatPhotoGap(150)).toBe("2h 30m");
  });
});

describe("parseScheduleForm", () => {
  it("gives validateScheduleRule a rule it accepts", () => {
    const raw = parseScheduleForm(
      form([
        ["effectiveFrom", "2026-11-03"],
        ["days", "5"],
        ["days", "1"],
        ["mainWeekday", "1"],
        ["perDay", "2"],
        ["photoGap", "3h"],
        ["deadlineHour", "12"],
      ]),
    );
    expect(validateScheduleRule(raw)).toEqual({
      ok: true,
      value: { effectiveFrom: "2026-11-03", days: [1, 5], mainWeekday: 1, perDay: 2, photoGapMinutes: 180, deadlineHour: 12, weekBoundary: "starts" },
    });
  });
  it("leaves missing fields empty, so the validator names each", () => {
    const raw = parseScheduleForm(form([]));
    expect(raw).toEqual({ effectiveFrom: "", days: [], mainWeekday: "", perDay: "", photoGapMinutes: "", deadlineHour: "", weekBoundary: "" });
    const checked = validateScheduleRule(raw);
    expect(checked.ok ? [] : Object.keys(checked.errors).sort()).toEqual(
      ["days", "deadlineHour", "effectiveFrom", "mainWeekday", "perDay", "photoGapMinutes"],
    );
  });
  it("lets the validator reject a gap outside its limits", () => {
    const raw = parseScheduleForm(form([["photoGap", "13h"]]));
    expect(raw.photoGapMinutes).toBe("780");
    expect(validateScheduleRule(raw)).toMatchObject({ ok: false, errors: { photoGapMinutes: expect.any(String) } });
  });
});

describe("cleanWhatsappName", () => {
  it("trims, collapses spaces and drops the marks WhatsApp adds", () => {
    expect(cleanWhatsappName("\u200E Sam \u00A0 Lee\u202F")).toBe("Sam Lee");
    expect(cleanWhatsappName(null)).toBe("");
  });
});

describe("parseImportSettingsForm", () => {
  it("reads one coach name per line, cleaned, without blank lines", () => {
    const raw = parseImportSettingsForm(
      form([
        ["phoneTimeZone", "America/New_York"],
        ["dateOrder", "MDY"],
        ["coachNames", "Coach\r\n\n  \u200ECoach   Two  \n\u200F\n"],
      ]),
    );
    expect(raw).toEqual({ phoneTimeZone: "America/New_York", dateOrder: "MDY", coachNames: ["Coach", "Coach Two"] });
    expect(validateImportSettings(raw).ok).toBe(true);
  });
  it("lets the validator reject a bad zone and no names", () => {
    const checked = validateImportSettings(parseImportSettingsForm(form([["phoneTimeZone", "Mars/Base"]])));
    expect(checked.ok ? [] : Object.keys(checked.errors).sort()).toEqual(["coachNames", "dateOrder", "phoneTimeZone"]);
  });
});

describe("parseTemplateForm", () => {
  it("reads a new template's rows into what the validator takes", () => {
    const fields = JSON.stringify([
      { key: "", question: "Weight this morning?", type: "number", optional: false, min: "80", max: "", units: "lb lbs" },
      { key: "", question: "Energy", type: "scale", optional: true, min: "1", max: "10", units: "" },
    ]);
    const raw = parseTemplateForm(form([["templateId", ""], ["name", " Standard "], ["fields", fields]]));
    expect(raw.templateId).toBeNull();
    let n = 0;
    const checked = validateTemplate(raw, () => `k${++n}`);
    expect(checked).toEqual({
      ok: true,
      value: {
        name: "Standard",
        fields: [
          { key: "k1", question: "Weight this morning?", type: "number", optional: false, min: 80, max: null, units: ["lb", "lbs"] },
          { key: "k2", question: "Energy", type: "scale", optional: true, min: 1, max: 10, units: [] },
        ],
      },
    });
  });

  it("keeps the id and version of a template being edited", () => {
    const raw = parseTemplateForm(form([["templateId", "abc"], ["baseVersion", "3"], ["name", "x"], ["fields", "[]"]]));
    expect(raw).toMatchObject({ templateId: "abc", baseVersion: 3 });
    expect(parseTemplateForm(form([["baseVersion", ""]])).baseVersion).toBeNull();
  });

  it("treats unreadable questions as none, so the validator refuses them", () => {
    const checked = validateTemplate(parseTemplateForm(form([["name", "x"], ["fields", "{oops"]])));
    expect(checked).toEqual({ ok: false, errors: { fields: "Add at least one question" } });
  });
});
