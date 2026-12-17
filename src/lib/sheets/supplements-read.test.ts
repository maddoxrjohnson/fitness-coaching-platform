import { describe, expect, it } from "vitest";
import { diffPlans } from "../plan/diff";
import { type Plan, emptyPlan } from "../plan/types";
import { validatePlan } from "../plan/validate";
import { cellIndex } from "./sheet-write";
import { SUPPLEMENT_CELL_ADDRESSES, SUPPLEMENTS_TAB, planToSupplementsTab, supplementCell } from "./supplement-cells";
import {
  type SupplementsReadCell,
  type SupplementsTabRead,
  supplementCellDiffs,
  supplementPathCell,
  supplementsFromSheet,
  supplementsLayoutProblems,
  supplementsSaveRefusals,
  supplementsTabFromResponse,
} from "./supplements-read";

// All data here is made up.

const LABELS = { A1: "SUPPLEMENT PROTOCOL", A3: "Supplement", B3: "Daily dosage", C3: "Timing", D3: "With / without food", E3: "Notes", F3: "Link" };

const text = (value: string): SupplementsReadCell => ({ userEnteredValue: { stringValue: value }, effectiveValue: { stringValue: value } });
const number = (value: number, format?: string, shown = String(value)): SupplementsReadCell => ({
  userEnteredValue: { numberValue: value },
  effectiveValue: { numberValue: value },
  formattedValue: shown,
  ...(format ? { effectiveFormat: { numberFormat: { type: format } } } : {}),
});
const formula = (source: string, shown: string): SupplementsReadCell => ({ userEnteredValue: { formulaValue: source }, effectiveValue: { stringValue: shown } });

/** A Supplements tab as Google returns it: the template's labels, plus `cells` (A1 address to cell). */
function fakeTab(cells: Record<string, SupplementsReadCell> = {}): SupplementsTabRead {
  const all: Record<string, SupplementsReadCell> = { ...Object.fromEntries(Object.entries(LABELS).map(([a1, label]) => [a1, text(label)])), ...cells };
  const rows: SupplementsReadCell[][] = [];
  for (const [a1, cell] of Object.entries(all)) {
    const { row, column } = cellIndex(a1);
    (rows[row] ??= [])[column] = cell;
  }
  // Rows and cells nothing was typed in come back as empty objects or not at all.
  return { rows: Array.from(rows, (r) => Array.from(r ?? [], (c) => c ?? {})) };
}

/** A managed list: two supplements with a gap between them, one with a plain-number dosage. */
function list(): Plan {
  const p = emptyPlan();
  p.supplements.managed = true;
  p.supplements.rows[0] = { name: "Test powder", dosage: "5", timing: "Morning", withFood: "With food", notes: "Test note", link: "https://example.com/test" };
  p.supplements.rows[3] = { name: "Test capsule", dosage: "2 caps", timing: "", withFood: "", notes: "", link: "" };
  return p;
}

/** The tab holding exactly what the app would write for `plan`. */
const tabOf = (plan: Plan, over: Record<string, SupplementsReadCell> = {}) =>
  fakeTab({
    ...Object.fromEntries(
      Object.entries(planToSupplementsTab(plan)[SUPPLEMENTS_TAB])
        .filter(([, v]) => v !== "")
        .map(([a1, v]) => [a1, typeof v === "number" ? number(v) : text(String(v))]),
    ),
    ...over,
  });

describe("supplementsTabFromResponse", () => {
  const data = { rowData: [{ values: [text("SUPPLEMENT PROTOCOL")] }] };

  it("takes the Supplements grid", () => {
    const tab = supplementsTabFromResponse({ sheets: [{ properties: { title: "Logbook" } }, { properties: { title: SUPPLEMENTS_TAB }, data: [data] }] });
    expect(tab.rows[0][0].effectiveValue?.stringValue).toBe("SUPPLEMENT PROTOCOL");
  });

  it("refuses a read without the tab or not from A1", () => {
    expect(() => supplementsTabFromResponse({ sheets: [{ properties: { title: "Logbook" }, data: [data] }] })).toThrow(/no Supplements tab/);
    expect(() => supplementsTabFromResponse({ sheets: [{ properties: { title: SUPPLEMENTS_TAB }, data: [{ ...data, startRow: 3 }] }] })).toThrow(/from A1/);
  });
});

describe("supplementsLayoutProblems", () => {
  it("passes the template's labels, spaces around them included", () => {
    expect(supplementsLayoutProblems(fakeTab())).toEqual([]);
    expect(supplementsLayoutProblems(fakeTab({ C3: text(" Timing ") }))).toEqual([]);
  });

  it("names a title and a heading that differ", () => {
    expect(supplementsLayoutProblems(fakeTab({ A1: text("SUPPLEMENTS"), B3: text("Dose") }))).toEqual(["Supplements!A1", "Supplements!B3"]);
  });

  it("fails every label on an empty tab", () => {
    expect(supplementsLayoutProblems({ rows: [] })).toHaveLength(7);
  });
});

describe("supplementsFromSheet", () => {
  it("reads back exactly the list the app would write, gaps kept by position and a plain-number dosage as its text", () => {
    const plan = list();
    const read = supplementsFromSheet(tabOf(plan));
    expect(read.problems).toEqual([]);
    expect(read.supplements).toEqual(plan.supplements);
    expect(read.sheet[supplementCell(0, "dosage")]).toBe(5);
    expect(read.supplements.rows[1].name).toBe("");
    expect(read.supplements.rows[3].name).toBe("Test capsule");
    expect(read.count).toBe(2);
    expect(Object.keys(read.sheet)).toHaveLength(SUPPLEMENT_CELL_ADDRESSES.size);
    expect(supplementCellDiffs(plan, read.sheet)).toEqual({ differ: [], sameText: [] });
  });

  it("reads an empty tab as an empty managed list", () => {
    const read = supplementsFromSheet(fakeTab());
    expect(read.problems).toEqual([]);
    expect(read.supplements).toEqual({ ...emptyPlan().supplements, managed: true });
    expect(read.count).toBe(0);
  });

  it("refuses a formula, a HYPERLINK formula, a date, TRUE/FALSE and an error by address, without the cell's content", () => {
    const read = supplementsFromSheet(
      fakeTab({
        A4: formula('="Secret powder"', "Secret powder"),
        F5: { ...formula('=HYPERLINK("https://example.com/secret","Secret shop")', "Secret shop"), hyperlink: "https://example.com/secret" },
        B6: number(46244, "DATE", "10-Aug"),
        D7: { userEnteredValue: { boolValue: true } },
        C8: { userEnteredValue: { errorValue: { type: "REF" } } },
      }),
    );
    expect(read.problems).toEqual([
      "Supplements!A4 holds a formula",
      "Supplements!F5 holds a formula",
      expect.stringMatching(/^Supplements!B6 is a date or time/),
      "Supplements!D7 holds TRUE or FALSE, not text",
      "Supplements!C8 holds an error value",
    ]);
    expect(read.problems.join(" ")).not.toMatch(/Secret|46244|example/);
    expect(read.supplements.rows[0].name).toBe("");
  });

  it("refuses a number shown another way than its plain text", () => {
    const read = supplementsFromSheet(fakeTab({ A4: text("Test powder"), B4: number(0.8, "PERCENT", "80%"), B5: number(3, "NUMBER", "3.0") }));
    expect(read.problems).toEqual(["B4", "B5"].map((a1) => expect.stringMatching(new RegExp(`^Supplements!${a1} is a number shown through a number format`))));
    expect(read.problems.join(" ")).not.toMatch(/80%|0\.8/);
  });

  it("refuses a link behind other text, on the cell or on part of its text, and takes a link that is its own text", () => {
    const read = supplementsFromSheet(
      fakeTab({
        F4: { ...text("Secret shop"), hyperlink: "https://example.com/secret" },
        E5: { ...text("See the secret page"), textFormatRuns: [{}, { format: { link: { uri: "https://example.com/secret" } } }] },
        F6: { ...text("https://example.com/test"), hyperlink: "https://example.com/test" },
        F7: { ...text("https://example.com/test "), textFormatRuns: [{ format: { link: { uri: "https://example.com/test" } } }, { format: {} }] },
      }),
    );
    expect(read.problems).toEqual([
      "Supplements!F4 holds a link behind other text; type the address itself on the sheet",
      "Supplements!E5 holds a link behind other text; type the address itself on the sheet",
    ]);
    expect(read.sheet.F4).toBe("");
    expect(read.supplements.rows[2].link).toBe("https://example.com/test");
    expect(read.supplements.rows[3].link).toBe("https://example.com/test ");
  });

  it("takes an address Sheets linked inside a sentence, and refuses a sentence whose linked run says something else", () => {
    const sentence = "See https://example.com/test today";
    const run = (startIndex: number, uri?: string) => ({ startIndex, format: uri === undefined ? {} : { link: { uri }, underline: true } });
    const read = supplementsFromSheet(
      fakeTab({
        E4: { ...text(sentence), hyperlink: "https://example.com/test", textFormatRuns: [{ format: {} }, run(4, "https://example.com/test"), run(28)] },
        E5: { ...text(sentence), textFormatRuns: [{ format: {} }, run(4, "https://example.com/secret"), run(28)] },
      }),
    );
    expect(read.problems).toEqual(["Supplements!E5 holds a link behind other text; type the address itself on the sheet"]);
    expect(read.supplements.rows[0].notes).toBe(sentence);
    expect(read.sheet.E5).toBe("");
  });

  it("refuses a link on the cell's format that is not the whole text, even when the run inside it is the address", () => {
    const sentence = "See https://example.com/test today";
    const run = (startIndex: number, uri?: string) => ({ startIndex, format: uri === undefined ? {} : { link: { uri }, underline: true } });
    const format = (uri: string) => ({ userEnteredFormat: { textFormat: { link: { uri } } } });
    const read = supplementsFromSheet(
      fakeTab({
        E4: { ...text(sentence), ...format("https://example.com/secret"), textFormatRuns: [{ format: {} }, run(4, "https://example.com/test"), run(28)] },
        E5: { ...text("https://example.com/test"), ...format("https://example.com/test") },
      }),
    );
    expect(read.problems).toEqual(["Supplements!E4 holds a link behind other text; type the address itself on the sheet"]);
    expect(read.supplements.rows[1].notes).toBe("https://example.com/test");
  });

  it("refuses text formatted in part, and takes a linked run with Sheets' own styling and runs with no format of their own", () => {
    const read = supplementsFromSheet(
      fakeTab({
        E4: { ...text("Secret bold words"), textFormatRuns: [{ format: {} }, { startIndex: 7, format: { bold: true } }] },
        F5: { ...text("https://example.com/test"), hyperlink: "https://example.com/test", textFormatRuns: [{ startIndex: 0, format: { link: { uri: "https://example.com/test" }, underline: true, foregroundColorStyle: { rgbColor: { blue: 1 } } } }] },
        E6: { ...text("Test plain"), textFormatRuns: [{ format: {} }, { startIndex: 5, format: {} }] },
      }),
    );
    const part = (at: string) => `${at} holds text formatted in part (bold, colour and the like); Update sheet would drop that formatting, so retype the text on the sheet (Clear formatting would also wipe the cell's own font and wrap)`;
    expect(read.problems).toEqual([part("Supplements!E4")]);
    expect(read.problems.join(" ")).not.toMatch(/Secret/);
    expect(read.sheet.E4).toBe("");
    expect(read.supplements.rows[1].link).toBe("https://example.com/test");
    expect(read.supplements.rows[2].notes).toBe("Test plain");
  });

  it("refuses a smart chip, even when its typed text looks like an address", () => {
    const read = supplementsFromSheet(
      fakeTab({
        F4: { ...text("https://example.com/secret"), chipRuns: [{ startIndex: 0, chip: { richLinkProperties: { uri: "https://example.com/secret" } } }] },
        E5: { ...text("@"), chipRuns: [{ startIndex: 0, chip: { personProperties: { email: "secret@example.com" } } }] },
        F6: { ...text("https://example.com/test"), chipRuns: [] },
      }),
    );
    expect(read.problems).toEqual(["F4", "E5"].map((a1) => `Supplements!${a1} holds a smart chip (a link or person shown as a chip); type the address itself on the sheet`));
    expect(read.sheet.F4).toBe("");
    expect(read.supplements.rows[2].link).toBe("https://example.com/test");
  });

  it("refuses anything typed below the fifteen rows, by address, and ignores empty cells there", () => {
    const read = supplementsFromSheet(
      tabOf(list(), {
        A19: text("Secret powder"),
        F30: number(3),
        C25: { ...text(""), userEnteredValue: undefined },
        D27: { chipRuns: [{ startIndex: 0, chip: { richLinkProperties: { uri: "https://example.com/secret" } } }] },
        A31: text("Secret note"),
      }),
    );
    expect(read.problems).toEqual(["A19", "D27", "F30"].map((a1) => `Supplements!${a1} holds something below the 15 supplement rows (a row may have been inserted); move it into rows 4 to 18 or clear it`));
    expect(read.count).toBe(2);
    const refused = supplementsSaveRefusals({ read, hasPlan: true, alreadyManaged: false, valid: true, diffs: { differ: [], sameText: [] }, otherChanges: 0 });
    expect(refused).toEqual([expect.stringMatching(/3 supplement cell\(s\) could not be read/)]);
  });
});

describe("validation of a read list", () => {
  it("fails a filled row without a name, which maps to its name cell", () => {
    const read = supplementsFromSheet(fakeTab({ B9: text("1 scoop") }));
    expect(read.problems).toEqual([]);
    const checked = validatePlan({ ...emptyPlan(), supplements: read.supplements });
    expect(checked.ok).toBe(false);
    if (checked.ok) return;
    expect(Object.keys(checked.errors).map(supplementPathCell)).toEqual(["A9"]);
  });
});

describe("supplementCellDiffs", () => {
  /** The plan as the script builds it: the read list through validatePlan. */
  const validated = (tab: SupplementsTabRead) => {
    const read = supplementsFromSheet(tab);
    const checked = validatePlan({ ...emptyPlan(), supplements: read.supplements });
    if (!checked.ok) throw new Error(JSON.stringify(checked.errors));
    return { read, plan: checked.plan };
  };

  it("counts a number held as text and padded text as reading the same", () => {
    const { read, plan } = validated(tabOf(list(), { B4: text("5"), A7: text("  Test capsule ") }));
    expect(plan.supplements.rows[3].name).toBe("Test capsule");
    expect(supplementCellDiffs(plan, read.sheet)).toEqual({ differ: [], sameText: ["Supplements!B4", "Supplements!A7"] });
  });

  it("reports a cell the app would write differently", () => {
    const { read, plan } = validated(tabOf(list()));
    const edited = structuredClone(plan);
    edited.supplements.rows[0].timing = "Evening";
    edited.supplements.rows[14].name = "Test tablet";
    expect(supplementCellDiffs(edited, read.sheet)).toEqual({ differ: ["Supplements!C4", "Supplements!A18"], sameText: [] });
  });

  it("adds only supplement fields to a plan", () => {
    const { plan } = validated(tabOf(list()));
    expect(diffPlans(emptyPlan(), plan).every((c) => c.fieldPath.startsWith("supplements."))).toBe(true);
  });
});

describe("supplementPathCell", () => {
  it("maps supplement paths to their cells and nothing else", () => {
    expect(supplementPathCell("supplements.rows.0.name")).toBe("A4");
    expect(supplementPathCell("supplements.rows.3.dosage")).toBe("B7");
    expect(supplementPathCell("supplements.rows.14.link")).toBe("F18");
    for (const path of ["supplements.managed", "supplements.rows.15.name", "supplements.rows.0.brand", "training.days.mon.session", "cardio.notes"]) expect(supplementPathCell(path)).toBeNull();
  });

  it("covers every supplement cell", () => {
    const paths = Array.from({ length: 15 }, (_, i) => ["name", "dosage", "timing", "withFood", "notes", "link"].map((f) => `supplements.rows.${i}.${f}`)).flat();
    expect(new Set(paths.map(supplementPathCell))).toEqual(new Set(SUPPLEMENT_CELL_ADDRESSES));
  });
});

describe("supplementsSaveRefusals", () => {
  const read = supplementsFromSheet(tabOf(list()));
  const ok = { read, hasPlan: true, alreadyManaged: false, valid: true, diffs: { differ: [], sameText: ["Supplements!B4"] }, otherChanges: 0 };

  it("allows a clean read, cells stored another way included", () => {
    expect(supplementsSaveRefusals(ok)).toEqual([]);
  });

  it("refuses each condition on its own", () => {
    expect(supplementsSaveRefusals({ ...ok, hasPlan: false })).toEqual([expect.stringMatching(/no saved plan/)]);
    expect(supplementsSaveRefusals({ ...ok, alreadyManaged: true })).toEqual([expect.stringMatching(/already manages/)]);
    expect(supplementsSaveRefusals({ ...ok, read: { ...read, problems: ["Supplements!A4 holds a formula"] } })).toEqual([expect.stringMatching(/1 supplement cell\(s\) could not be read/)]);
    expect(supplementsSaveRefusals({ ...ok, valid: false })).toEqual([expect.stringMatching(/does not validate/)]);
    expect(supplementsSaveRefusals({ ...ok, diffs: { differ: ["Supplements!A4"], sameText: [] } })).toEqual([expect.stringMatching(/1 supplement cell\(s\) would change/)]);
    expect(supplementsSaveRefusals({ ...ok, otherChanges: 2 })).toEqual([expect.stringMatching(/2 plan field\(s\) outside supplements/)]);
  });
});
