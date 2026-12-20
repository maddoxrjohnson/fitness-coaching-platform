import { describe, expect, it, vi } from "vitest";
import { focusFirstError, forgetKept, keepInTab, openedAfresh, pick, readKept, takeKept, typedSoFar } from "./keep-typed";

const text = (name: string, value: string, type = "text") => ({ name, value, type });
const box = (name: string, value: string, checked: boolean, type = "checkbox") => ({ name, value, type, checked });

/** A tab's storage, as a function like the real one. */
function tab() {
  const m = new Map<string, string>();
  const store = {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
  return { m, store: () => store };
}

describe("typedSoFar", () => {
  it("reads typed text and ticked boxes by name, and leaves out what is empty, unticked or not a field", () => {
    expect(
      typedSoFar([
        text("name", "Sam Sample"),
        text("email", "", "email"),
        text("body", " two\nlines ", "textarea"),
        box("agree", "on", true),
        box("days", "mon", true),
        box("days", "tue", false),
        box("days", "wed", true),
        box("sex", "x", false, "radio"),
        text("", "no name"),
        text("timezone", "Europe/Paris", "select-one"),
        text("country", "", "select-one"),
        text("go", "Send", "submit"),
        { name: "group", type: "fieldset" },
      ]),
    ).toEqual({ text: { name: "Sam Sample", body: " two\nlines ", timezone: "Europe/Paris" }, ticked: { agree: ["on"], days: ["mon", "wed"] } });
  });
});

describe("keepInTab, readKept, forgetKept and takeKept", () => {
  it("gives the fields back once", () => {
    const { m, store } = tab();
    keepInTab("ask-form", { name: "Sam", body: "Hi" }, store);
    expect(takeKept("checkout-form", store)).toEqual({});
    expect(takeKept("ask-form", store)).toEqual({ name: "Sam", body: "Hi" });
    expect(m.size).toBe(0);
    expect(takeKept("ask-form", store)).toEqual({});
  });

  it("reads without removing, until forgotten", () => {
    const { m, store } = tab();
    keepInTab("intake", { goal: "Muscle", restDays: ["1", "2"] }, store);
    expect(readKept("intake", store)).toEqual({ goal: "Muscle", restDays: ["1", "2"] });
    expect(readKept("intake", store)).toEqual({ goal: "Muscle", restDays: ["1", "2"] });
    forgetKept("intake", store);
    expect(m.size).toBe(0);
    expect(readKept("intake", store)).toEqual({});
  });

  it("does nothing where the browser blocks storage, and drops what it cannot read", () => {
    const blocked = () => {
      throw new DOMException("denied", "SecurityError");
    };
    expect(() => keepInTab("k", { a: "b" }, blocked)).not.toThrow();
    expect(takeKept("k", blocked)).toEqual({});
    expect(readKept("k", blocked)).toEqual({});
    expect(() => forgetKept("k", blocked)).not.toThrow();
    const { m, store } = tab();
    for (const raw of ["{not json", "null", '"text"']) {
      m.set("k", raw);
      expect(takeKept("k", store), raw).toEqual({});
      expect(m.size).toBe(0);
    }
  });
});

describe("openedAfresh", () => {
  it("is true only for a new visit, not for Back, Forward, a reload or a browser that cannot say", () => {
    expect(openedAfresh(() => [{ type: "navigate" }])).toBe(true);
    for (const type of ["back_forward", "reload", "prerender"]) expect(openedAfresh(() => [{ type }]), type).toBe(false);
    expect(openedAfresh(() => [])).toBe(false);
    expect(
      openedAfresh(() => {
        throw new Error("no performance");
      }),
    ).toBe(false);
  });
});

describe("pick", () => {
  it("takes only the named fields that hold text", () => {
    expect(pick(["name", "email", "phone"], { name: "Sam", email: "", phone: 5, company_url_2: "bot" })).toEqual({ name: "Sam" });
  });
});

describe("focusFirstError", () => {
  const el = () => ({ focus: vi.fn(), scrollIntoView: vi.fn() });

  it("focuses the first field to fix, in the middle of the screen", () => {
    const [field, message] = [el(), el()];
    const form = { querySelector: vi.fn(() => field) };
    focusFirstError(form as unknown as ParentNode, message as unknown as HTMLElement);
    expect(form.querySelector).toHaveBeenCalledWith('[aria-invalid="true"]');
    expect(field.focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(field.scrollIntoView).toHaveBeenCalledWith({ block: "center" });
    expect(message.focus).not.toHaveBeenCalled();
  });

  it("focuses the message when no field is marked", () => {
    const message = el();
    focusFirstError({ querySelector: () => null } as unknown as ParentNode, message as unknown as HTMLElement);
    focusFirstError(null, message as unknown as HTMLElement);
    expect(message.focus).toHaveBeenCalledTimes(2);
  });
});
