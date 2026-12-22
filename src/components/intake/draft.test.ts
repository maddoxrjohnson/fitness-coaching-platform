import { describe, expect, it } from "vitest";
import type { IntakeState } from "@/app/intake/actions";
import type { IntakeLinkState } from "@/lib/intake/submit";
import { draftIsOver, forgetWhenOver, keepDraft, readDraft, resultIsOver, withTyped } from "./draft";

function tab() {
  const m = new Map<string, string>();
  const store = {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
  return { m, store: () => store };
}

describe("the intake draft", () => {
  it("gives back each kind of answer, as often as the page loads, under its own link only", () => {
    const { store } = tab();
    const values = { goal: "Build muscle", height: "5 ft 10", meals: "4", restDays: ["6", "0"], about: "", lagging: "" };
    keepDraft("intake-a", values, store);
    const kept = { goal: "Build muscle", height: "5 ft 10", meals: "4", restDays: ["6", "0"] };
    expect(readDraft("intake-a", 2026, store)).toEqual(kept);
    expect(readDraft("intake-a", 2026, store)).toEqual(kept);
    expect(readDraft("intake-b", 2026, store)).toEqual({});
  });

  it("is removed once every answer is cleared", () => {
    const { m, store } = tab();
    keepDraft("intake-a", { goal: "x", restDays: ["1"] }, store);
    keepDraft("intake-a", { goal: "", restDays: [] }, store);
    expect(m.size).toBe(0);
  });

  it("takes only answers the form can hold, never a tick or signature", () => {
    const { m, store } = tab();
    m.set("k", JSON.stringify({ goal: 5, height: ["x"], meals: "99", restDays: ["1", "x", 2], checkinDay: "1", agree: "on", signedName: "Sam Sample", gone: "old" }));
    expect(readDraft("k", 2026, store)).toEqual({ restDays: ["1"], checkinDay: "1" });
    m.set("k", JSON.stringify({ restDays: "1" }));
    expect(readDraft("k", 2026, store)).toEqual({});
  });

  it("gives back the video call answer and the times, kept even while a no hides them, so a yes brings them back", () => {
    const { m, store } = tab();
    keepDraft("k", { call: "no", callTimes: "Weekday evenings" }, store);
    expect(readDraft("k", 2026, store)).toEqual({ call: "no", callTimes: "Weekday evenings" });
    m.set("k", JSON.stringify({ call: "maybe", callTimes: ["x"] }));
    expect(readDraft("k", 2026, store)).toEqual({});
  });

  it("gives back the date of birth's three menus, each only if the menu can hold it", () => {
    const { m, store } = tab();
    const parts = { "birthDate-month": "3", "birthDate-day": "14", "birthDate-year": "2001" };
    keepDraft("k", { goal: "x", ...parts }, store);
    expect(readDraft("k", 2026, store)).toEqual({ goal: "x", ...parts });
    m.set("k", JSON.stringify({ "birthDate-month": "13", "birthDate-day": "31", "birthDate-year": "01", birthDate: "2001-03-14" }));
    expect(readDraft("k", 2026, store)).toEqual({ "birthDate-day": "31" });
    // Only years the menu offers: 2026 back to 1926.
    m.set("k", JSON.stringify({ "birthDate-year": "2027" }));
    expect(readDraft("k", 2026, store)).toEqual({});
    m.set("k", JSON.stringify({ "birthDate-year": "1925" }));
    expect(readDraft("k", 2026, store)).toEqual({});
    m.set("k", JSON.stringify({ "birthDate-year": "1926" }));
    expect(readDraft("k", 2026, store)).toEqual({ "birthDate-year": "1926" });
  });

  it("loads a draft kept before the date of birth was asked", () => {
    const { m, store } = tab();
    m.set("k", JSON.stringify({ goal: "Build muscle", height: "5 ft 10", restDays: ["6"] }));
    expect(readDraft("k", 2026, store)).toEqual({ goal: "Build muscle", height: "5 ft 10", restDays: ["6"] });
  });

  it("lets what was typed before the page was ready win, and adds its ticked days to the draft's", () => {
    expect(withTyped({ goal: "Old", height: "5 ft 10", restDays: ["1", "2"] }, { goal: "New", restDays: ["2", "3"], meals: "4" })).toEqual({
      goal: "New",
      height: "5 ft 10",
      restDays: ["1", "2", "3"],
      meals: "4",
    });
  });
});

describe("when the draft goes", () => {
  // A record, so a new link state must be placed here too.
  const over: Record<IntakeLinkState | "error", boolean> = {
    form: false,
    confirming: false,
    error: false,
    invalid: true,
    expired: true,
    repeat: true,
    waitlisted: true,
    submitted: true,
  };

  it("goes once the link takes no form any more, not while a payment confirms or the page failed to load", () => {
    for (const [state, gone] of Object.entries(over)) expect(draftIsOver(state as IntakeLinkState), state).toBe(gone);
  });

  it("goes with the result itself, even when the page is hidden and renders no effects", async () => {
    const results: [IntakeState, boolean][] = [
      [{ status: "sent" }, true],
      [{ status: "sent", waitlisted: true }, true],
      [{ status: "closed", state: "submitted" }, true],
      [{ status: "closed", state: "confirming" }, false],
      [{ status: "error", message: "Fix the highlighted answers.", errors: {} }, false],
    ];
    for (const [result, gone] of results) {
      const { m, store } = tab();
      keepDraft("k", { goal: "x" }, store);
      expect(await forgetWhenOver(async () => result, "k", store)({ status: "idle" }, new FormData())).toBe(result);
      expect(resultIsOver(result)).toBe(gone);
      expect(m.size, JSON.stringify(result)).toBe(gone ? 0 : 1);
    }
  });
});
