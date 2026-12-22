import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import ShowDateForm from "./checkins/ShowDateForm";
import StageForm from "./checkins/StageForm";
import WhatsappNameForm from "./checkins/WhatsappNameForm";
import NoteForm from "./pipeline/NoteForm";
import { findInTree } from "./plan/test-tree";
import { runHook } from "./test-hook";
import { useSavedValue } from "./use-saved-value";

/** What the field shows after each step: a new saved value, or one the coach types, maybe while a save is under way. */
const field = (...steps: { saved: string; typed?: string; pending?: boolean }[]) => {
  let typedAt = -1;
  return runHook(
    steps.map((s, i) => ({ ...s, i })),
    ({ saved, typed, pending = false, i }) => {
      const [value, setValue] = useSavedValue(saved, pending);
      if (typed !== undefined && typedAt < i) {
        typedAt = i;
        setValue(typed);
      }
      return value;
    },
  );
};

describe("useSavedValue", () => {
  it("shows a value saved somewhere else since, as long as the field was not edited", () => {
    expect(field({ saved: "" }, { saved: "Test Client" }, { saved: "Test C" })).toEqual(["", "Test Client", "Test C"]);
  });

  it("keeps what the coach typed when the saved value changes under it", () => {
    expect(field({ saved: "old" }, { saved: "old", typed: "typed" }, { saved: "from elsewhere" })).toEqual(["old", "typed", "typed"]);
  });

  it("keeps what was typed once it is saved, and follows the saved value again from there", () => {
    expect(field({ saved: "old" }, { saved: "old", typed: "new" }, { saved: "new" }, { saved: "newer" })).toEqual(["old", "new", "new", "newer"]);
  });

  it("keeps a value typed back while the save is under way", () => {
    expect(field({ saved: "old" }, { saved: "old", typed: "new" }, { saved: "old", typed: "old", pending: true }, { saved: "new" })).toEqual(["old", "new", "old", "old"]);
  });
});

// The forms whose value has a second way to change: another page's form, Bring in sheet, Reopen or a payment.
describe("a form on a page Next keeps, back after its value was saved somewhere else", () => {
  it.each<[string, (current: string) => ReactElement, [string, string], string]>([
    ["the stage", (current) => StageForm({ clientId: "c1", current }), ["active", "lapsed"], '<option value="lapsed" selected="">'],
    ["the WhatsApp name", (current) => WhatsappNameForm({ clientId: "c1", current }), ["", "Test Client"], 'value="Test Client"'],
    ["the show date", (current) => ShowDateForm({ clientId: "c1", current }), ["", "2026-11-14"], 'value="2026-11-14"'],
    ["my note", (current) => NoteForm({ id: "a1", current }), ["", "Test note"], ">Test note</textarea>"],
  ])("shows %s as saved now", (_what, form, [before, now], shown) => {
    const [first, back] = runHook([before, now], form).map((el) => renderToStaticMarkup(el));
    expect(first).not.toContain(shown);
    expect(back).toContain(shown);
  });

  // Saved without what the server leaves out, so the field is not taken for edited from then on.
  it.each<[string, (current: string) => ReactElement, [string, string, string], string]>([
    ["my note", (current) => NoteForm({ id: "a1", current }), ["Call Friday\n", "Call Friday", "Call Monday"], ">Call Monday</textarea>"],
    ["the WhatsApp name", (current) => WhatsappNameForm({ clientId: "c1", current }), ["\u200eTest  Client", "Test Client", "Test C"], 'value="Test C"'],
  ])("shows %s as saved now, after one typed with spaces or marks the server drops", (_what, form, [typed, stored, now], shown) => {
    let sent = false;
    const [, , back] = runHook(["", stored, now], (current) => {
      const el = form(current);
      const [box] = findInTree(el, (props) => props.name === "note" || props.name === "whatsappName");
      if (!sent) (box.props.onChange as (e: unknown) => void)({ target: { value: typed } });
      sent = true;
      return el;
    });
    expect(renderToStaticMarkup(back)).toContain(shown);
  });
});
