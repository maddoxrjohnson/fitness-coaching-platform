import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { BringInFormState } from "@/app/app/bring-in-actions";
import type { BringInState } from "@/lib/bring-in/state";

// All data here is made up.

// The actions are stand-ins: a static render never calls them, and a test can give one an answer to show.
const answers = vi.hoisted(() => new Map<unknown, unknown>());
vi.mock("@/app/app/bring-in-actions", () => ({
  readPlanAction: vi.fn(),
  importHistoryAction: vi.fn(),
  convertSheetAction: vi.fn(),
  trialCopyAction: vi.fn(),
  readPartAction: vi.fn(),
}));
vi.mock("@/app/app/sheet-actions", () => ({ linkSheetAction: vi.fn(), updateSheetAction: vi.fn() }));
vi.mock("@/app/app/checkin-actions", () => ({ saveWhatsappNameAction: vi.fn() }));
vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();
  return { ...react, useActionState: (action: unknown, initial: unknown) => [answers.has(action) ? answers.get(action) : initial, () => {}, false] };
});

const actions = await import("@/app/app/bring-in-actions");
const { default: BringInSteps } = await import("./BringInSteps");
const { default: CheckSaveStep } = await import("./CheckSaveStep");
const { default: ConvertStep, trialPassedSince } = await import("./ConvertStep");

const ID = "00000000-0000-4000-8000-000000000001";
const IDLE_STATE: BringInFormState = { status: "idle" };
const NOT_DONE = { done: false, at: null };
const AT = new Date("2026-12-10T15:00:00Z");
const NONE: BringInState = {
  sheetLinked: NOT_DONE,
  planRead: NOT_DONE,
  historyImported: NOT_DONE,
  converted: { ...NOT_DONE, sheetPlanVersion: null },
  parts: { training: NOT_DONE, supplements: NOT_DONE, dayNotes: NOT_DONE, dashboard: NOT_DONE, standardTexts: NOT_DONE },
};

const page = (state: BringInState, sheetFileId: string | null = "client-file-1") =>
  renderToStaticMarkup(<BringInSteps clientId={ID} name="Sam Fiction" sheetFileId={sheetFileId} whatsappName={null} state={state} />);

/** A step's markup, from its heading to the next step. */
const step = (html: string, n: number) => html.slice(html.indexOf(`<h2 class="m-0 text-[16px] font-semibold">${n}. `), n < 7 ? html.indexOf(`<h2 class="m-0 text-[16px] font-semibold">${n + 1}. `) : undefined);
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) => ({ text: m[1], disabled: /\bdisabled=""/.test(m[0]) }));

describe("Bring in sheet steps", () => {
  it("locks every step after Link the sheet until it is linked, saying which comes first", () => {
    const html = page(NONE, null);
    expect(html).toMatch(/^<ol role="list"/);
    expect(step(html, 2)).toContain('name="sheetLink"');
    expect(step(html, 3)).toContain("Link the sheet first (step 2).");
    expect(step(html, 4)).toContain("Link the sheet first (step 2).");
    expect(step(html, 5)).toContain("Link the sheet first (step 2).");
    expect(step(html, 6)).toContain("Convert the sheet first (step 5).");
    for (const n of [3, 4, 5, 6]) expect(buttons(step(html, n))).toEqual([]);
  });

  it("offers the next step ready, its Save closed until a clean Check, and locks the ones after it", () => {
    const html = page({ ...NONE, sheetLinked: { done: true, at: AT } });
    expect(step(html, 2)).toContain("Done");
    expect(step(html, 2)).toContain("Dec 10, 2026");
    expect(buttons(step(html, 3))).toEqual([
      { text: "Check", disabled: false },
      { text: "Save", disabled: true },
    ]);
    expect(step(html, 3)).toContain("Save opens after a clean Check.");
    expect(step(html, 4)).toContain("Read the plan first (step 3).");
    expect(step(html, 5)).toContain("Import the coaching history first (step 4).");
    expect(buttons(step(html, 4))).toEqual([]);
  });

  it("shows done steps with their dates and no buttons, and points to Update sheet once converted", () => {
    const done = { done: true, at: AT };
    const html = page({ ...NONE, sheetLinked: done, planRead: done, historyImported: done, converted: { ...done, sheetPlanVersion: 2 }, parts: { ...NONE.parts, training: done } });
    for (const n of [3, 4, 5]) {
      expect(step(html, n), `step ${n}`).toMatch(/Done<\/span><span class="dash-muted">Dec 10, 2026<\/span>/);
      expect(buttons(step(html, n)).map((b) => b.text)).not.toContain("Check");
    }
    // Converted: no buttons left in step 5; step 6's one Update sheet sets the app's protection.
    expect(step(html, 5)).toContain("replaces the sheet&#x27;s protection with the app&#x27;s");
    expect(buttons(step(html, 5))).toEqual([]);
    expect(buttons(step(html, 6)).filter((b) => b.text === "Update sheet from saved plan")).toHaveLength(1);
    // Training is done; the other four parts are ready, each with its Check and a closed Save.
    expect(buttons(step(html, 6)).filter((b) => b.text === "Check")).toHaveLength(4);
    expect(buttons(step(html, 6)).filter((b) => b.text === "Save").every((b) => b.disabled)).toBe(true);
  });

  it("offers Update sheet in a ready conversion step, to record a conversion Google applied but the app did not", () => {
    const done = { done: true, at: AT };
    const html = page({ ...NONE, sheetLinked: done, planRead: done, historyImported: done });
    expect(step(html, 5)).toContain("If Check says the sheet is already converted, press Update sheet to record it.");
    expect(buttons(step(html, 5)).map((b) => b.text)).toEqual(["Check", "Make a trial copy", "Apply", "Update sheet from saved plan"]);
  });

  it("says the history was not imported when the sheet was converted without it", () => {
    const done = { done: true, at: null };
    const html = page({ ...NONE, sheetLinked: done, planRead: done, converted: { ...done, sheetPlanVersion: 1 } });
    expect(step(html, 4)).toContain("Not imported: the sheet is already converted");
    expect(step(html, 5)).toMatch(/Done<\/span><\/p>/); // no date known
  });
});

describe("a step's Check and Save", () => {
  const render = (answer: BringInFormState) => {
    answers.set(actions.readPlanAction, answer);
    try {
      return renderToStaticMarkup(<CheckSaveStep clientId={ID} action={actions.readPlanAction} ready what="the plan read" />);
    } finally {
      answers.clear();
    }
  };

  it("opens Save after a clean Check and shows its report", () => {
    const html = render({
      status: "done",
      mode: "check",
      message: "Save would save this as plan version 1. Nothing was written.",
      result: { ok: true, message: "Save would save this as plan version 1. Nothing was written.", lines: ["layout: matches", "read problems: 0"], counts: { computedCells: 1183 }, problems: [], warnings: ["High day: calories typed differ"] },
    });
    expect(buttons(html)).toEqual([
      { text: "Check", disabled: false },
      { text: "Save", disabled: false },
    ]);
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain("Save would save this as plan version 1. Nothing was written.");
    expect(html).toContain("1 warning");
    expect(html).toContain("<li>High day: calories typed differ</li>");
    expect(html).toContain('<span class="dash-muted">computed cells</span> <span class="tabular-nums">1183</span>');
    expect(html).toContain("layout: matches\nread problems: 0");
    expect(html).not.toContain("Save opens after a clean Check.");
  });

  it("keeps Save closed after a Check with problems, listing them as errors", () => {
    const html = render({
      status: "done",
      mode: "check",
      message: "Nothing was written: fix the sheet first.",
      result: { ok: false, message: "Nothing was written: fix the sheet first.", lines: [], counts: {}, problems: ["High day!C12: label differs", "Plan!B4: not a number"], warnings: [] },
    });
    expect(buttons(html)).toEqual([
      { text: "Check", disabled: false },
      { text: "Save", disabled: true },
    ]);
    expect(html).toContain('<p class="dash-err m-0">Nothing was written: fix the sheet first.</p>');
    expect(html).toContain("2 problems");
    // The closed Save is tied to the hint that says why.
    const hint = html.match(/<span id="([^"]+)" class="dash-muted text-\[13px\]">Save opens after a clean Check.<\/span>/)?.[1];
    expect(hint).toBeTruthy();
    expect(html).toContain(`aria-describedby="${hint}"`);
    expect(html).toMatch(/<ul class="dash-err[^"]*"><li>High day!C12: label differs<\/li><li>Plan!B4: not a number<\/li><\/ul>/);
  });

  it("keeps Save closed after a Save that was refused, so it is checked again first", () => {
    const html = render({ status: "done", mode: "save", message: "Refused.", result: { ok: false, message: "Refused.", lines: [], counts: {}, problems: ["Refused."], warnings: [] } });
    expect(buttons(html)[1]).toEqual({ text: "Save", disabled: true });
  });

  it("shows a failure the step threw as an error, with no report", () => {
    const html = render({ status: "error", mode: "check", message: "The Google connection has expired or was removed. Reconnect Google on Settings." });
    expect(html).toContain('<p class="dash-err m-0">The Google connection has expired');
    expect(html).not.toContain("Report,");
  });
});

describe("Convert the sheet", () => {
  it("opens the trial copy and Apply after a clean Check, and gives the copy's link to open in a new tab", () => {
    answers.set(actions.convertSheetAction, { status: "done", mode: "check", message: "Nothing blocks the conversion. Nothing was written.", result: { ok: true, message: "Nothing blocks the conversion. Nothing was written.", lines: [], counts: {}, problems: [], warnings: [] } });
    answers.set(actions.trialCopyAction, {
      status: "done",
      mode: "copy",
      message: "Copy converted and read back: cells written: 3.",
      result: { ok: true, message: "Copy converted and read back: cells written: 3.", lines: [], counts: { cellsWritten: 3 }, problems: [], warnings: [] },
      copy: { name: "Test sheet (trial)", url: "https://docs.google.com/spreadsheets/d/copy-1/edit", private: true },
    });
    const html = renderToStaticMarkup(<ConvertStep clientId={ID} ready />);
    answers.clear();
    // The copy shown was not made after this Check (none was, on this render), so Apply stays closed.
    expect(buttons(html)).toEqual([
      { text: "Check", disabled: false },
      { text: "Make a trial copy", disabled: false },
      { text: "Apply", disabled: true },
    ]);
    expect(html).toContain("Make a trial copy and look at every tab first.");
    expect(html).toMatch(/<button[^>]*aria-describedby="[^"]+"[^>]*>Apply<\/button>/);
    expect(html).toMatch(/<a [^>]*href="https:\/\/docs.google.com\/spreadsheets\/d\/copy-1\/edit" target="_blank" rel="noreferrer">/);
    expect(html).toContain("Open every tab, then trash the copy yourself.");
  });

  it("opens Apply only after a trial copy that passed, made since the latest clean Check", () => {
    const result = (ok: boolean) => ({ ok, message: "", lines: [], counts: {}, problems: [], warnings: [] });
    const check: BringInFormState = { status: "done", mode: "check", message: "", result: result(true) };
    const passed: BringInFormState = { status: "done", mode: "copy", message: "", result: result(true) };
    expect(trialPassedSince(check, passed, check)).toBe(true);
    // No copy yet, a copy that failed, or one made before a new Check.
    expect(trialPassedSince(check, IDLE_STATE, check)).toBe(false);
    expect(trialPassedSince(check, { ...passed, result: result(false) }, check)).toBe(false);
    expect(trialPassedSince({ ...check }, passed, check)).toBe(false);
    expect(trialPassedSince(check, passed, null)).toBe(false);
    // A Check with problems never opens it.
    const dirty: BringInFormState = { ...check, result: result(false) };
    expect(trialPassedSince(dirty, passed, dirty)).toBe(false);
    // Nor does an error from the copy.
    expect(trialPassedSince(check, { status: "error", mode: "copy", message: "Expired." }, check)).toBe(false);
  });

  it("keeps the trial copy and Apply closed before a clean Check", () => {
    const html = renderToStaticMarkup(<ConvertStep clientId={ID} ready />);
    expect(buttons(html)).toEqual([
      { text: "Check", disabled: false },
      { text: "Make a trial copy", disabled: true },
      { text: "Apply", disabled: true },
    ]);
  });
});
