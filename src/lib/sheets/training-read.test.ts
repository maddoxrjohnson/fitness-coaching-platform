import { describe, expect, it } from "vitest";
import { diffPlans } from "../plan/diff";
import { type Plan, WEEKDAYS, emptyPlan } from "../plan/types";
import { validatePlan } from "../plan/validate";
import { cellIndex } from "./sheet-write";
import { TRAINING_CELL_ADDRESSES, TRAINING_TAB, exerciseCell, planToTrainingTab, sessionCell } from "./training-cells";
import {
  type TrainingReadCell,
  type TrainingTabRead,
  hiddenBlocksToShow,
  trainingCellDiffs,
  trainingFromSheet,
  trainingLayoutProblems,
  trainingPathCell,
  trainingSaveRefusals,
  trainingTabFromResponse,
} from "./training-read";

// All data here is made up.

const DAY_NAMES = ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY", "SUNDAY"];
const HEADINGS = ["Exercise", "Warmup Sets", "Working Sets", "Rep Range", "RIR", "Notes"];

const text = (value: string): TrainingReadCell => ({ userEnteredValue: { stringValue: value }, effectiveValue: { stringValue: value } });
const number = (value: number, format?: string, shown = String(value)): TrainingReadCell => ({
  userEnteredValue: { numberValue: value },
  effectiveValue: { numberValue: value },
  formattedValue: shown,
  ...(format ? { effectiveFormat: { numberFormat: { type: format } } } : {}),
});
const formula = (source: string, shown: string): TrainingReadCell => ({ userEnteredValue: { formulaValue: source }, effectiveValue: { stringValue: shown } });

/** A Training Plan tab as Google returns it: the template's labels, plus `cells` (A1 address to cell). Saturday's and Sunday's exercise rows are hidden, as in the template. */
function fakeTab(cells: Record<string, TrainingReadCell> = {}): TrainingTabRead {
  const all: Record<string, TrainingReadCell> = { A1: text("TRAINING PLAN"), A10: text("Program:"), A11: text("Phase / Block:"), D11: text("Span") };
  DAY_NAMES.forEach((name, d) => {
    const banner = 13 + 13 * d;
    all[`A${banner}`] = formula(`="DAY ${d + 1}"`, `DAY ${d + 1}  —  ${name}  —  ${d % 2 ? "REST DAY" : "TRAINING DAY"}`);
    all[`B${banner + 1}`] = formula(`="${name}"`, name);
    HEADINGS.forEach((label, c) => (all[`${"ABCDEF"[c]}${banner + 2}`] = text(label)));
  });
  Object.assign(all, cells);
  const rows: TrainingReadCell[][] = [];
  for (const [a1, cell] of Object.entries(all)) {
    const { row, column } = cellIndex(a1);
    (rows[row] ??= [])[column] = cell;
  }
  // Rows and cells nothing was typed in come back as empty objects or not at all.
  const filledRows = Array.from(rows, (r) => Array.from(r ?? [], (c) => c ?? {}));
  const hidden = Array.from({ length: 102 }, (_, i) => (i + 1 >= 80 && i + 1 <= 89) || (i + 1 >= 93 && i + 1 <= 102));
  return { rows: filledRows, hidden };
}

/** A managed programme: Monday two exercises with a gap, a Saturday exercise, and the top fields. */
function programme(): Plan {
  const p = emptyPlan();
  p.rotation.mon.training = "train";
  p.training.managed = true;
  p.training.program = "Test programme";
  p.training.phase = "Block 1";
  p.training.span = "4 weeks";
  p.training.days.mon.session = "Test push";
  p.training.days.mon.exercises[0] = { name: "Test press", warmupSets: "2", workingSets: "3", repRange: "8-10", rir: "1-2", notes: "Test note" };
  p.training.days.mon.exercises[2] = { name: "Test fly", warmupSets: "", workingSets: "2.5", repRange: "12", rir: "0", notes: "" };
  p.training.days.sat.exercises[8] = { name: "Test walk", warmupSets: "", workingSets: "1", repRange: "", rir: "", notes: "" };
  return p;
}

/** The tab holding exactly what the app would write for `plan`. */
const tabOf = (plan: Plan, over: Record<string, TrainingReadCell> = {}) =>
  fakeTab({
    ...Object.fromEntries(
      Object.entries(planToTrainingTab(plan)[TRAINING_TAB])
        .filter(([, v]) => v !== "")
        .map(([a1, v]) => [a1, typeof v === "number" ? number(v) : text(String(v))]),
    ),
    ...over,
  });

describe("trainingTabFromResponse", () => {
  const data = { rowMetadata: Array.from({ length: 102 }, (_, i) => (i === 80 ? { hiddenByUser: true } : {})), rowData: [{ values: [text("TRAINING PLAN")] }] };

  it("takes the Training Plan grid and the hidden rows", () => {
    const tab = trainingTabFromResponse({ sheets: [{ properties: { title: "Logbook" } }, { properties: { title: TRAINING_TAB }, data: [data] }] });
    expect(tab.rows[0][0].effectiveValue?.stringValue).toBe("TRAINING PLAN");
    expect(tab.hidden.filter(Boolean)).toHaveLength(1);
    expect(tab.hidden[80]).toBe(true);
  });

  it("refuses a read without the tab, not from A1, or silent about the rows", () => {
    expect(() => trainingTabFromResponse({ sheets: [{ properties: { title: "Logbook" }, data: [data] }] })).toThrow(/no Training Plan tab/);
    expect(() => trainingTabFromResponse({ sheets: [{ properties: { title: TRAINING_TAB }, data: [{ ...data, startRow: 3 }] }] })).toThrow(/from A1/);
    expect(() => trainingTabFromResponse({ sheets: [{ properties: { title: TRAINING_TAB }, data: [{ ...data, rowMetadata: [] }] }] })).toThrow(/hidden/);
  });
});

describe("trainingLayoutProblems", () => {
  it("passes the template's labels, whatever the banners say about rest", () => {
    expect(trainingLayoutProblems(fakeTab())).toEqual([]);
  });

  it("names a top label, a banner and a heading that differ", () => {
    const problems = trainingLayoutProblems(fakeTab({ A10: text("Programme"), A26: text("DAY 3  —  WEDNESDAY"), D41: text("Reps") }));
    expect(problems).toEqual(["Training Plan!A10", "Training Plan!A26", "Training Plan!D41"]);
  });

  it("fails every block on an empty tab", () => {
    expect(trainingLayoutProblems({ rows: [], hidden: [] })).toHaveLength(4 + 7 * 7);
  });
});

describe("trainingFromSheet", () => {
  it("reads back exactly the programme the app would write, with no cell differing", () => {
    const plan = programme();
    const read = trainingFromSheet(tabOf(plan));
    expect(read.problems).toEqual([]);
    expect(read.training).toEqual(plan.training);
    expect(Object.keys(read.sheet)).toHaveLength(TRAINING_CELL_ADDRESSES.size);
    expect(read.counts.mon).toEqual({ exercises: 2, session: true });
    expect(read.counts.sat).toEqual({ exercises: 1, session: false });
    expect(read.counts.tue).toEqual({ exercises: 0, session: false });
    expect(trainingCellDiffs(plan, read.sheet)).toEqual({ differ: [], sameText: [] });
  });

  it("reads an empty tab as an empty managed programme", () => {
    const read = trainingFromSheet(fakeTab());
    expect(read.problems).toEqual([]);
    expect(read.training).toEqual({ ...emptyPlan().training, managed: true });
  });

  it("refuses a formula, a date, TRUE/FALSE and an error by address, without the cell's content", () => {
    const read = trainingFromSheet(
      fakeTab({
        [exerciseCell("mon", 0, "name")]: formula('="Secret lift"', "Secret lift"),
        [exerciseCell("mon", 1, "repRange")]: number(46244, "DATE", "10-Aug"),
        [exerciseCell("tue", 0, "rir")]: { userEnteredValue: { boolValue: true } },
        [sessionCell("wed")]: { userEnteredValue: { errorValue: { type: "REF" } } },
      }),
    );
    expect(read.problems).toHaveLength(4);
    expect(read.problems.join(" ")).toMatch(/Training Plan!A16 holds a formula/);
    expect(read.problems.join(" ")).toMatch(/Training Plan!D17 is a date or time/);
    expect(read.problems.join(" ")).toMatch(/Training Plan!E29 holds TRUE or FALSE/);
    expect(read.problems.join(" ")).toMatch(/Training Plan!A40 holds an error value/);
    expect(read.problems.join(" ")).not.toMatch(/Secret|46244/);
    expect(read.training.days.mon.exercises[0].name).toBe("");
  });

  it("refuses a number that is shown another way than its plain text", () => {
    const read = trainingFromSheet(
      fakeTab({
        [exerciseCell("mon", 0, "notes")]: number(0.8, "PERCENT", "80%"),
        [exerciseCell("mon", 1, "workingSets")]: number(3, "NUMBER", "3.0"),
        [exerciseCell("mon", 2, "rir")]: { userEnteredValue: { numberValue: 2 } },
      }),
    );
    expect(read.problems).toEqual(["F16", "C17", "E18"].map((a1) => expect.stringMatching(new RegExp(`^Training Plan!${a1} is a number shown through a number format`))));
    expect(read.problems.join(" ")).not.toMatch(/80%|0\.8/);
  });

  it("takes a plain number as its text, and a number in a plain-format rep range cell too", () => {
    const read = trainingFromSheet(fakeTab({ [exerciseCell("mon", 0, "name")]: text("Test press"), [exerciseCell("mon", 0, "repRange")]: number(12), [exerciseCell("mon", 0, "workingSets")]: number(2.5, "NUMBER") }));
    expect(read.problems).toEqual([]);
    expect(read.training.days.mon.exercises[0]).toMatchObject({ repRange: "12", workingSets: "2.5" });
  });
  it("refuses a link behind other text, on the cell or on part of its text, and takes a link that is its own text", () => {
    const read = trainingFromSheet(
      fakeTab({
        [exerciseCell("mon", 0, "name")]: { ...text("Secret lift"), hyperlink: "https://example.com/secret" },
        [exerciseCell("mon", 0, "notes")]: { ...text("See the secret video"), textFormatRuns: [{}, { startIndex: 8, format: { link: { uri: "https://example.com/secret" } } }] },
        [exerciseCell("mon", 1, "notes")]: { ...text("https://example.com/test"), hyperlink: "https://example.com/test" },
        [exerciseCell("mon", 2, "notes")]: {
          ...text("https://example.com/test "),
          textFormatRuns: [{ format: { link: { uri: "https://example.com/test" }, underline: true, foregroundColorStyle: { rgbColor: { blue: 1 } } } }, { startIndex: 24, format: {} }],
        },
      }),
    );
    expect(read.problems).toEqual(["A16", "F16"].map((a1) => `Training Plan!${a1} holds a link behind other text; type the address itself on the sheet`));
    expect(read.problems.join(" ")).not.toMatch(/Secret|secret/);
    expect(read.sheet.A16).toBe("");
    expect(read.training.days.mon.exercises[0].name).toBe("");
    expect(read.training.days.mon.exercises[1].notes).toBe("https://example.com/test");
    expect(read.training.days.mon.exercises[2].notes).toBe("https://example.com/test ");
  });

  it("takes typed addresses Sheets linked inside a sentence, and refuses a sentence whose linked run says something else", () => {
    const style = { underline: true, foregroundColorStyle: { rgbColor: { blue: 1 } } };
    const sentence = "Slow negatives, see https://example.com/test";
    const two = "https://example.com/a then https://example.com/b";
    const read = trainingFromSheet(
      fakeTab({
        [exerciseCell("mon", 0, "notes")]: { ...text(sentence), hyperlink: "https://example.com/test", textFormatRuns: [{}, { startIndex: 20, format: { link: { uri: "https://example.com/test" }, ...style } }] },
        [exerciseCell("mon", 1, "notes")]: {
          ...text(two),
          textFormatRuns: [{ format: { link: { uri: "https://example.com/a" }, ...style } }, { startIndex: 21, format: {} }, { startIndex: 27, format: { link: { uri: "https://example.com/b" }, ...style } }],
        },
        [exerciseCell("mon", 2, "notes")]: { ...text("Secret cue, see video"), textFormatRuns: [{}, { startIndex: 16, format: { link: { uri: "https://example.com/video" }, ...style } }] },
      }),
    );
    expect(read.problems).toEqual(["Training Plan!F18 holds a link behind other text; type the address itself on the sheet"]);
    expect(read.training.days.mon.exercises[0].notes).toBe(sentence);
    expect(read.training.days.mon.exercises[1].notes).toBe(two);
  });

  it("refuses text formatted in part, a linked run included, and takes runs with no format of their own", () => {
    const read = trainingFromSheet(
      fakeTab({
        [exerciseCell("mon", 0, "notes")]: { ...text("Secret bold words"), textFormatRuns: [{ format: {} }, { startIndex: 7, format: { bold: true } }] },
        [exerciseCell("mon", 1, "notes")]: { ...text("https://example.com/test"), hyperlink: "https://example.com/test", textFormatRuns: [{ format: { link: { uri: "https://example.com/test" }, underline: true, bold: true } }] },
        [exerciseCell("mon", 2, "notes")]: { ...text("Test plain"), textFormatRuns: [{ format: {} }, { startIndex: 5, format: {} }] },
      }),
    );
    const part = (at: string) => `${at} holds text formatted in part (bold, colour and the like); Update sheet would drop that formatting, so retype the text on the sheet (Clear formatting would also wipe the cell's own font and wrap)`;
    expect(read.problems).toEqual([part("Training Plan!F16"), part("Training Plan!F17")]);
    expect(read.problems.join(" ")).not.toMatch(/Secret/);
    expect(read.sheet.F16).toBe("");
    expect(read.sheet.F17).toBe("");
    expect(read.training.days.mon.exercises[2].notes).toBe("Test plain");
  });

  it("refuses a smart chip, even when its typed text looks like an address", () => {
    const read = trainingFromSheet(
      fakeTab({
        [exerciseCell("mon", 0, "notes")]: { ...text("https://example.com/secret"), chipRuns: [{ startIndex: 0, chip: { richLinkProperties: { uri: "https://example.com/secret" } } }] },
        [exerciseCell("mon", 1, "name")]: { ...text("@"), chipRuns: [{ startIndex: 0, chip: { personProperties: { email: "secret@example.com" } } }] },
        [exerciseCell("mon", 2, "notes")]: { ...text("https://example.com/test"), chipRuns: [] },
      }),
    );
    expect(read.problems).toEqual(["F16", "A17"].map((a1) => `Training Plan!${a1} holds a smart chip (a link or person shown as a chip); type the address itself on the sheet`));
    expect(read.problems.join(" ")).not.toMatch(/secret/);
    expect(read.sheet.F16).toBe("");
    expect(read.training.days.mon.exercises[0].notes).toBe("");
    expect(read.training.days.mon.exercises[2].notes).toBe("https://example.com/test");
  });
});

describe("trainingCellDiffs", () => {
  /** The plan as the script builds it: the read programme through validatePlan. */
  const validated = (tab: TrainingTabRead) => {
    const read = trainingFromSheet(tab);
    const checked = validatePlan({ ...emptyPlan(), training: read.training });
    if (!checked.ok) throw new Error(JSON.stringify(checked.errors));
    return { read, plan: checked.plan };
  };

  it("counts text held as a number, a number held as text and padded text as reading the same", () => {
    const tab = tabOf(programme(), {
      [exerciseCell("mon", 0, "repRange")]: number(10),
      [exerciseCell("mon", 0, "workingSets")]: text("3"),
      [exerciseCell("mon", 0, "name")]: text("  Test press "),
    });
    const { read, plan } = validated(tab);
    expect(plan.training.days.mon.exercises[0]).toMatchObject({ name: "Test press", repRange: "10", workingSets: "3" });
    expect(trainingCellDiffs(plan, read.sheet)).toEqual({ differ: [], sameText: ["Training Plan!A16", "Training Plan!C16", "Training Plan!D16"] });
  });

  it("reports a cell the app would write differently", () => {
    const { read, plan } = validated(tabOf(programme()));
    const edited = structuredClone(plan);
    edited.training.days.mon.exercises[0].name = "Test bench";
    edited.training.days.fri.session = "Test legs";
    expect(trainingCellDiffs(edited, read.sheet)).toEqual({ differ: ["Training Plan!A16", "Training Plan!A66"], sameText: [] });

  });

  it("adds only training fields to a plan", () => {
    const before = emptyPlan();
    const { plan } = validated(tabOf(programme()));
    expect(diffPlans(before, plan).every((c) => c.fieldPath.startsWith("training."))).toBe(true);
  });
});

describe("trainingPathCell", () => {
  it("maps training paths to their cells and nothing else", () => {
    expect(trainingPathCell("training.program")).toBe("B10");
    expect(trainingPathCell("training.span")).toBe("E11");
    expect(trainingPathCell("training.days.mon.session")).toBe("A14");
    expect(trainingPathCell("training.days.mon.exercises.3.repRange")).toBe("D19");
    expect(trainingPathCell("training.days.sun.exercises.8.notes")).toBe("F102");
    for (const path of ["training.managed", "training.days.xyz.session", "training.days.mon.exercises.9.name", "training.days.mon.exercises.0.reps", "cardio.notes"]) expect(trainingPathCell(path)).toBeNull();
  });

  it("covers every programme cell", () => {
    const paths = ["training.program", "training.phase", "training.span", ...WEEKDAYS.flatMap((d) => [`training.days.${d}.session`, ...Array.from({ length: 9 }, (_, i) => ["name", "warmupSets", "workingSets", "repRange", "rir", "notes"].map((f) => `training.days.${d}.exercises.${i}.${f}`)).flat()])];
    expect(new Set(paths.map(trainingPathCell))).toEqual(new Set(TRAINING_CELL_ADDRESSES));
  });
});

describe("hiddenBlocksToShow", () => {
  it("names the hidden blocks of days the programme uses, and no shown or unused one", () => {
    const plan = programme(); // Monday trains (shown), Saturday holds an exercise (hidden), Sunday is unused (hidden)
    expect(hiddenBlocksToShow(plan, fakeTab())).toEqual(["rows 78-89"]);
    plan.training.managed = false;
    expect(hiddenBlocksToShow(plan, fakeTab())).toEqual([]);
  });
});

describe("trainingSaveRefusals", () => {
  const read = trainingFromSheet(tabOf(programme()));
  const ok = { read, hasPlan: true, alreadyManaged: false, valid: true, diffs: { differ: [], sameText: ["Training Plan!D16"] }, otherChanges: 0 };

  it("allows a clean read, cells stored another way included", () => {
    expect(trainingSaveRefusals(ok)).toEqual([]);
  });

  it("refuses each condition on its own", () => {
    expect(trainingSaveRefusals({ ...ok, hasPlan: false })).toEqual([expect.stringMatching(/no saved plan/)]);
    expect(trainingSaveRefusals({ ...ok, alreadyManaged: true })).toEqual([expect.stringMatching(/already manages/)]);
    expect(trainingSaveRefusals({ ...ok, read: { ...read, problems: ["Training Plan!A16 holds a formula"] } })).toEqual([expect.stringMatching(/1 programme cell\(s\) could not be read/)]);
    expect(trainingSaveRefusals({ ...ok, valid: false })).toEqual([expect.stringMatching(/does not validate/)]);
    expect(trainingSaveRefusals({ ...ok, diffs: { differ: ["Training Plan!A16"], sameText: [] } })).toEqual([expect.stringMatching(/1 programme cell\(s\) would change/)]);
    expect(trainingSaveRefusals({ ...ok, otherChanges: 2 })).toEqual([expect.stringMatching(/2 plan field\(s\) outside training/)]);
  });

  it("refuses a read with a chip, a link behind other text or text formatted in part", () => {
    const plan = programme();
    const read = trainingFromSheet(
      tabOf(plan, {
        [exerciseCell("mon", 0, "name")]: { ...text("Test press"), chipRuns: [{ startIndex: 0, chip: { richLinkProperties: { uri: "https://example.com/test" } } }] },
        [exerciseCell("mon", 0, "notes")]: { ...text("Test note"), hyperlink: "https://example.com/test" },
        [exerciseCell("mon", 2, "name")]: { ...text("Test fly"), textFormatRuns: [{ format: {} }, { startIndex: 5, format: { bold: true } }] },
      }),
    );
    expect(read.problems).toEqual([expect.stringMatching(/^Training Plan!A16 holds a smart chip/), expect.stringMatching(/^Training Plan!F16 holds a link behind other text/), expect.stringMatching(/^Training Plan!A18 holds text formatted in part/)]);
    expect(trainingSaveRefusals({ ...ok, read })).toEqual(["3 programme cell(s) could not be read"]);
  });
});
