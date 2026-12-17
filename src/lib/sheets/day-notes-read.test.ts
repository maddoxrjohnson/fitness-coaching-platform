import { describe, expect, it } from "vitest";
import { diffPlans } from "../plan/diff";
import { DIETS, type DietKey, MAX_MEALS, type Plan, emptyPlan } from "../plan/types";
import { validatePlan } from "../plan/validate";
import { DAY_NOTES_CELL_ADDRESSES, mealNotesCell, mealWaterCell, planToDayNotesCells } from "./day-notes-cells";
import {
  DAY_NOTES_READ_RANGES,
  type DayNotesReadCell,
  type DayNotesTabsRead,
  dayNotesCellDiffs,
  dayNotesFromSheet,
  dayNotesLayoutProblems,
  dayNotesPathCell,
  dayNotesSaveRefusals,
  dayNotesTabsFromResponse,
} from "./day-notes-read";
import { DAY_TAB, intraRow, mealFirstRow } from "./day-tab-cells";
import { cellIndex } from "./sheet-write";

// All data here is made up.

const text = (value: string): DayNotesReadCell => ({ userEnteredValue: { stringValue: value }, effectiveValue: { stringValue: value } });
/** A number as the template's water box holds it: formatted `0.0`. */
const water = (value: number, shown = value.toFixed(1)): DayNotesReadCell => ({
  userEnteredValue: { numberValue: value },
  effectiveValue: { numberValue: value },
  formattedValue: shown,
  effectiveFormat: { numberFormat: { type: "NUMBER", pattern: "0.0" } },
});
/** A number in an unformatted (General) cell. */
const plain = (value: number): DayNotesReadCell => ({ userEnteredValue: { numberValue: value }, effectiveValue: { numberValue: value }, formattedValue: String(value) });
const formula = (source: string, shown: string): DayNotesReadCell => ({ userEnteredValue: { formulaValue: source }, effectiveValue: { stringValue: shown } });

/** The template's labels, and what else the read boxes hold that the reader must ignore: the salt boxes, the ADDED SALT labels and the intra lines' formulas. */
function templateCells(): Record<string, DayNotesReadCell> {
  const cells: Record<string, DayNotesReadCell> = { M10: text("FOOD SENSITIVITIES"), O20: text("NOTES") };
  for (let n = 1; n <= MAX_MEALS; n++) {
    const first = mealFirstRow(n);
    cells[`O${first + 5}`] = text("WATER (L)");
    cells[`O${first + 6}`] = text("ADDED SALT (tsp)");
    cells[`P${first + 6}`] = text("1/4");
    cells[`P${first + 7}`] = text("0");
    cells[`O${intraRow(n)}`] = formula('=IF(D30>0,"Test intra line","")', "Test intra line");
  }
  return cells;
}

/** Three day tabs as the reader takes them: the template's cells plus `over[diet]` (A1 address to cell). */
function fakeTabs(over: Partial<Record<DietKey, Record<string, DayNotesReadCell>>> = {}): DayNotesTabsRead {
  const tabOf = (diet: DietKey) => {
    const rows: DayNotesReadCell[][] = [];
    for (const [a1, cell] of Object.entries({ ...templateCells(), ...over[diet] })) {
      const { row, column } = cellIndex(a1);
      (rows[row] ??= [])[column] = cell;
    }
    return { rows };
  };
  return { high: tabOf("high"), low: tabOf("low"), refeed: tabOf("refeed") };
}

/** Managed notes: the same sensitivities everywhere, two High Day meals and one Low Day meal. */
function notes(): Plan {
  const p = emptyPlan();
  p.dayNotes.managed = true;
  p.dayNotes.sensitivities = "Test sensitivity";
  p.dayNotes.meals.high[0] = { notes: "Test note one", water: 0.5 };
  p.dayNotes.meals.high[3] = { notes: "", water: 10 };
  p.dayNotes.meals.low[1] = { notes: "Test note two", water: 0 };
  return p;
}

/** The tabs holding exactly what the app would write for `plan`. */
const tabsOf = (plan: Plan, over: Partial<Record<DietKey, Record<string, DayNotesReadCell>>> = {}) => {
  const app = planToDayNotesCells(plan);
  return fakeTabs(
    Object.fromEntries(
      DIETS.map((diet) => [
        diet,
        {
          ...Object.fromEntries(
            Object.entries(app[DAY_TAB[diet]] ?? {})
              .filter(([, v]) => v !== "")
              .map(([a1, v]) => [a1, typeof v === "number" ? water(v) : text(String(v))]),
          ),
          ...over[diet],
        },
      ]),
    ),
  );
};

describe("dayNotesTabsFromResponse", () => {
  const sheetOf = (title: string, grids: { startRow?: number; startColumn?: number; rowData?: { values?: DayNotesReadCell[] }[] }[]) => ({ properties: { title }, data: grids });
  const boxes = () => [
    { startRow: 9, startColumn: 12, rowData: [{ values: [text("FOOD SENSITIVITIES")] }, { values: [text("Test sensitivity")] }] },
    { startRow: 19, startColumn: 14, rowData: [{ values: [text("NOTES")] }, { values: [text("Test note"), water(1)] }] },
  ];

  it("places both boxes of each tab at their cells", () => {
    const tabs = dayNotesTabsFromResponse({ sheets: DIETS.map((diet) => sheetOf(DAY_TAB[diet], boxes())) });
    expect(tabs.low.rows[9][12].effectiveValue?.stringValue).toBe("FOOD SENSITIVITIES");
    expect(tabs.low.rows[10][12].effectiveValue?.stringValue).toBe("Test sensitivity");
    expect(tabs.refeed.rows[20][14].effectiveValue?.stringValue).toBe("Test note");
    expect(tabs.refeed.rows[20][15].userEnteredValue?.numberValue).toBe(1);
  });

  it("refuses a read without a tab or without one of its boxes", () => {
    expect(() => dayNotesTabsFromResponse({ sheets: [sheetOf(DAY_TAB.high, boxes()), sheetOf(DAY_TAB.low, boxes())] })).toThrow(/no Refeed Day tab/);
    const partial = DIETS.map((diet) => sheetOf(DAY_TAB[diet], diet === "low" ? boxes().slice(0, 1) : boxes()));
    expect(() => dayNotesTabsFromResponse({ sheets: partial })).toThrow(/did not return the Low Day tab from O20/);
  });

  it("asks for both boxes on each tab", () => {
    expect(DAY_NOTES_READ_RANGES).toEqual(DIETS.flatMap((diet) => [`'${DAY_TAB[diet]}'!M10:P17`, `'${DAY_TAB[diet]}'!O20:P104`]));
  });
});

describe("dayNotesLayoutProblems", () => {
  it("passes the template's labels, spaces around them included, with no notes heading over meals 2 to 8", () => {
    expect(dayNotesLayoutProblems(fakeTabs())).toEqual([]);
    expect(dayNotesLayoutProblems(fakeTabs({ low: { O37: text(" WATER (L) ") } }))).toEqual([]);
  });

  it("names each label that differs, by tab", () => {
    expect(dayNotesLayoutProblems(fakeTabs({ high: { M10: text("SENSITIVITIES") }, refeed: { O20: text("Notes"), O103: text("WATER") } }))).toEqual([
      "High Day!M10",
      "Refeed Day!O20",
      "Refeed Day!O103",
    ]);
  });

  it("fails every label on empty tabs", () => {
    expect(dayNotesLayoutProblems({ high: { rows: [] }, low: { rows: [] }, refeed: { rows: [] } })).toHaveLength(30);
  });
});

describe("dayNotesFromSheet", () => {
  it("reads back exactly the notes the app would write, and ignores the salt boxes, labels and intra formulas", () => {
    const plan = notes();
    const read = dayNotesFromSheet(tabsOf(plan));
    expect(read.problems).toEqual([]);
    expect(read.dayNotes).toEqual(plan.dayNotes);
    expect(read.sheet["High Day!P26"]).toBe(0.5);
    expect(read.sheet["Low Day!P37"]).toBe(0);
    expect(read.sheet["Refeed Day!M11"]).toBe("Test sensitivity");
    expect(Object.keys(read.sheet)).toHaveLength(51);
    expect(dayNotesCellDiffs(plan, read.sheet)).toEqual({ differ: [], sameText: [] });
  });

  it("reads empty tabs as blank managed notes", () => {
    const read = dayNotesFromSheet(fakeTabs());
    expect(read.problems).toEqual([]);
    expect(read.dayNotes).toEqual({ ...emptyPlan().dayNotes, managed: true });
  });

  it("refuses a formula, a date, TRUE/FALSE and an error by address, without the cell's content", () => {
    const read = dayNotesFromSheet(
      tabsOf(notes(), {
        high: { O21: formula('="Secret note"', "Secret note"), P37: { userEnteredValue: { errorValue: { type: "REF" } } } },
        low: { O43: { ...plain(46244), effectiveFormat: { numberFormat: { type: "DATE" } }, formattedValue: "10-Aug" }, P48: { ...water(46244, "10-Aug"), effectiveFormat: { numberFormat: { type: "DATE", pattern: "d-mmm" } } } },
        refeed: { O54: { userEnteredValue: { boolValue: true } } },
      }),
    );
    expect(read.problems).toEqual([
      "High Day!O21 holds a formula",
      "High Day!P37 holds an error value",
      expect.stringMatching(/^Low Day!O43 is a date or time/),
      expect.stringMatching(/^Low Day!P48 is a date or time/),
      "Refeed Day!O54 holds TRUE or FALSE, not text",
    ]);
    expect(read.problems.join(" ")).not.toMatch(/Secret|46244|10-Aug/);
    expect(read.dayNotes.meals.high[0].notes).toBe("");
    expect(read.sheet["High Day!O21"]).toBe("");
  });

  it("refuses a link behind other text and a smart chip, and takes a link that is its own text", () => {
    const read = dayNotesFromSheet(
      fakeTabs({
        high: {
          O21: { ...text("Secret page"), hyperlink: "https://example.com/secret" },
          O32: { ...text("See the secret page"), textFormatRuns: [{}, { format: { link: { uri: "https://example.com/secret" } } }] },
          O43: { ...text("https://example.com/test"), hyperlink: "https://example.com/test" },
          O54: { ...text("https://example.com/secret"), chipRuns: [{ startIndex: 0, chip: { richLinkProperties: { uri: "https://example.com/secret" } } }] },
          P26: { ...water(1), hyperlink: "https://example.com/secret" },
        },
      }),
    );
    expect(read.problems).toEqual([
      "High Day!O21 holds a link behind other text; type the address itself on the sheet",
      "High Day!P26 holds a link behind other text; type the address itself on the sheet",
      "High Day!O32 holds a link behind other text; type the address itself on the sheet",
      "High Day!O54 holds a smart chip (a link or person shown as a chip); type the address itself on the sheet",
    ]);
    expect(read.problems.join(" ")).not.toMatch(/Secret|secret page|example/);
    expect(read.dayNotes.meals.high[2].notes).toBe("https://example.com/test");
    expect(read.dayNotes.meals.high[0].water).toBeNull();
  });

  it("takes an address Sheets linked inside a sentence, and refuses a sentence whose linked run says something else", () => {
    const sentence = "See https://example.com/test today";
    const run = (startIndex: number, uri?: string) => ({ startIndex, format: uri === undefined ? {} : { link: { uri }, underline: true } });
    const read = dayNotesFromSheet(
      fakeTabs({
        high: {
          O21: { ...text(sentence), hyperlink: "https://example.com/test", textFormatRuns: [{ format: {} }, run(4, "https://example.com/test"), run(28)] },
          O32: { ...text(sentence), textFormatRuns: [{ format: {} }, run(4, "https://example.com/secret"), run(28)] },
        },
      }),
    );
    expect(read.problems).toEqual(["High Day!O32 holds a link behind other text; type the address itself on the sheet"]);
    expect(read.dayNotes.meals.high[0].notes).toBe(sentence);
    expect(read.dayNotes.meals.high[1].notes).toBe("");
  });

  it("refuses text formatted in part, and takes a linked run with Sheets' own styling and runs with no format of their own", () => {
    const read = dayNotesFromSheet(
      fakeTabs({
        high: {
          O21: { ...text("Secret bold words"), textFormatRuns: [{ format: {} }, { startIndex: 7, format: { bold: true } }] },
          O32: { ...text("https://example.com/test"), hyperlink: "https://example.com/test", textFormatRuns: [{ startIndex: 0, format: { link: { uri: "https://example.com/test" }, underline: true, foregroundColorStyle: { rgbColor: { blue: 1 } } } }] },
          O43: { ...text("Test plain"), textFormatRuns: [{ format: {} }, { startIndex: 5, format: {} }] },
        },
      }),
    );
    const part = (at: string) => `${at} holds text formatted in part (bold, colour and the like); Update sheet would drop that formatting, so retype the text on the sheet (Clear formatting would also wipe the cell's own font and wrap)`;
    expect(read.problems).toEqual([part("High Day!O21")]);
    expect(read.problems.join(" ")).not.toMatch(/Secret/);
    expect(read.dayNotes.meals.high[0].notes).toBe("");
    expect(read.dayNotes.meals.high[1].notes).toBe("https://example.com/test");
    expect(read.dayNotes.meals.high[2].notes).toBe("Test plain");
  });

  it("refuses text over the caps, counted after trimming", () => {
    const same = (value: string) => Object.fromEntries(DIETS.map((diet) => [diet, { M11: text(value) }]));
    expect(dayNotesFromSheet(fakeTabs(same(`  ${"s".repeat(500)}  `))).problems).toEqual([]);
    expect(dayNotesFromSheet(fakeTabs(same("s".repeat(501)))).problems).toEqual(DIETS.map((diet) => `${DAY_TAB[diet]}!M11 holds more than 500 characters; shorten it on the sheet`));
    const read = dayNotesFromSheet(fakeTabs({ low: { O21: text(`${"n".repeat(300)} `), O32: text("n".repeat(301)) } }));
    expect(read.problems).toEqual(["Low Day!O32 holds more than 300 characters; shorten it on the sheet"]);
    expect(read.dayNotes.meals.low[0].notes).toHaveLength(300);
  });

  it("refuses sensitivities that differ between the tabs in one problem naming the three cells, and takes padded copies as the same", () => {
    const read = dayNotesFromSheet(fakeTabs({ high: { M11: text("Secret one") }, low: { M11: text("Secret one") }, refeed: { M11: text("Secret two") } }));
    expect(read.problems).toEqual(["High Day!M11, Low Day!M11, Refeed Day!M11 hold different food sensitivities; make the three the same on the sheet"]);
    expect(dayNotesFromSheet(fakeTabs({ high: { M11: text("Secret") } })).problems).toHaveLength(1);
    const padded = dayNotesFromSheet(fakeTabs({ high: { M11: text("Test sensitivity") }, low: { M11: text(" Test sensitivity ") }, refeed: { M11: text("Test sensitivity") } }));
    expect(padded.problems).toEqual([]);
    expect(padded.dayNotes.sensitivities).toBe("Test sensitivity");
  });

  it("takes water from 0 to 10 in the 0.0 format and an empty box as null", () => {
    const read = dayNotesFromSheet(fakeTabs({ high: { P26: water(0), P37: water(10), P48: water(2.5), P59: text("") } }));
    expect(read.problems).toEqual([]);
    expect(read.dayNotes.meals.high.slice(0, 5).map((m) => m.water)).toEqual([0, 10, 2.5, null, null]);
  });

  it("refuses water out of range, typed as text, with a second decimal or in any format but 0.0", () => {
    const read = dayNotesFromSheet(
      fakeTabs({
        high: { P26: water(10.5), P37: water(-1), P48: text("2"), P59: water(1.25, "1.3") },
        low: { P26: plain(2), P37: { ...water(0.5, "50%"), effectiveFormat: { numberFormat: { type: "PERCENT", pattern: "0%" } } }, P48: { ...water(2, "2.00"), effectiveFormat: { numberFormat: { type: "NUMBER", pattern: "0.00" } } } },
      }),
    );
    expect(read.problems).toEqual([
      "High Day!P26 is not a number of litres from 0 to 10",
      "High Day!P37 is not a number of litres from 0 to 10",
      "High Day!P48 holds text, not a number of litres; type a number from 0 to 10 on the sheet",
      "High Day!P59 has more decimals than its 0.0 format shows; retype it on the sheet with one decimal",
      ...["P26", "P37", "P48"].map((a1) => `Low Day!${a1} is a number not shown in the template's 0.0 format; give the cell that format on the sheet`),
    ]);
    expect(read.problems.join(" ")).not.toMatch(/10\.5|1\.25|50%/);
    expect(read.dayNotes.meals.high.map((m) => m.water)).toEqual(Array(MAX_MEALS).fill(null));
    expect(read.sheet["Low Day!P26"]).toBe("");
  });

  it("refuses anything in a merged box's other cells, by address, and leaves the salt boxes, labels and intra row alone", () => {
    const read = dayNotesFromSheet(
      tabsOf(notes(), {
        high: { P21: text("Secret note"), M12: text("Secret sensitivity") },
        refeed: { O22: { chipRuns: [{ startIndex: 0, chip: { richLinkProperties: { uri: "https://example.com/secret" } } }] }, P102: plain(3), O25: { ...text(""), userEnteredValue: undefined } },
      }),
    );
    const merged = (at: string) => `${at} holds something inside a notes box but outside its first cell (the box may have been unmerged); move it into the box's first cell or clear it`;
    expect(read.problems).toEqual([merged("High Day!M12"), merged("High Day!P21"), merged("Refeed Day!O22"), merged("Refeed Day!P102")]);
    expect(read.problems.join(" ")).not.toMatch(/Secret|example/);
    expect(dayNotesFromSheet(tabsOf(notes())).problems).toEqual([]);
  });

  it("leaves an unreadable sensitivities cell out of the comparison, and the save is still refused", () => {
    const read = dayNotesFromSheet(fakeTabs({ high: { M11: formula('="Secret"', "Secret") }, low: { M11: text("Test sensitivity") }, refeed: { M11: text("Test sensitivity") } }));
    expect(read.problems).toEqual(["High Day!M11 holds a formula"]);
    expect(read.dayNotes.sensitivities).toBe("Test sensitivity");
    expect(dayNotesSaveRefusals({ read, hasPlan: true, alreadyManaged: false, valid: true, diffs: { differ: [], sameText: [] }, otherChanges: 0 })).toEqual([expect.stringMatching(/1 day notes problem\(s\)/)]);
  });

  it("takes a water box holding only spaces as empty, kept as typed so the compare lists it as stored another way", () => {
    const plan = notes();
    const read = dayNotesFromSheet(tabsOf(plan, { low: { P26: text("  ") } }));
    expect(read.problems).toEqual([]);
    expect(read.dayNotes.meals.low[0].water).toBeNull();
    expect(read.sheet["Low Day!P26"]).toBe("  ");
    expect(dayNotesCellDiffs(plan, read.sheet)).toEqual({ differ: [], sameText: ["Low Day!P26"] });
  });

  it("puts water 0 in a meal past the count among the cells that would change", () => {
    const plan = notes();
    const read = dayNotesFromSheet(tabsOf(plan, { low: { P81: water(0) } }));
    expect(read.problems).toEqual([]);
    expect(dayNotesCellDiffs({ ...plan, dayNotes: read.dayNotes }, read.sheet)).toEqual({ differ: ["Low Day!P81"], sameText: [] });
  });

  it("takes a plain number in a text box as its text, as supplements do", () => {
    const read = dayNotesFromSheet(fakeTabs({ refeed: { O21: plain(5) } }));
    expect(read.problems).toEqual([]);
    expect(read.dayNotes.meals.refeed[0].notes).toBe("5");
    expect(read.sheet["Refeed Day!O21"]).toBe(5);
  });

  it("reads a meal past the day's meal count, which the compare then shows would be cleared", () => {
    const plan = notes();
    const read = dayNotesFromSheet(tabsOf(plan, { low: { O76: text("Test late note"), P81: water(1) } }));
    expect(read.problems).toEqual([]);
    expect(read.dayNotes.meals.low[5]).toEqual({ notes: "Test late note", water: 1 });
    const checked = validatePlan({ ...plan, dayNotes: read.dayNotes });
    if (!checked.ok) throw new Error(JSON.stringify(checked.errors));
    expect(dayNotesCellDiffs(checked.plan, read.sheet).differ).toEqual(["Low Day!O76", "Low Day!P81"]);
  });
});

describe("dayNotesCellDiffs", () => {
  /** The plan as the script builds it: the read notes through validatePlan. */
  const validated = (tabs: DayNotesTabsRead) => {
    const read = dayNotesFromSheet(tabs);
    const checked = validatePlan({ ...emptyPlan(), dayNotes: read.dayNotes });
    if (!checked.ok) throw new Error(JSON.stringify(checked.errors));
    return { read, plan: checked.plan };
  };

  it("counts a number held as text and padded text as reading the same", () => {
    const { read, plan } = validated(tabsOf(notes(), { high: { O21: text("  Test note one ") }, low: { O21: plain(5) } }));
    expect(plan.dayNotes.meals.high[0].notes).toBe("Test note one");
    expect(dayNotesCellDiffs(plan, read.sheet)).toEqual({ differ: [], sameText: ["High Day!O21", "Low Day!O21"] });
  });

  it("reports a cell the app would write differently", () => {
    const { read, plan } = validated(tabsOf(notes()));
    const edited = structuredClone(plan);
    edited.dayNotes.meals.refeed[2].water = 1.5;
    edited.dayNotes.sensitivities = "Test other";
    expect(dayNotesCellDiffs(edited, read.sheet).differ).toEqual(["High Day!M11", "Low Day!M11", "Refeed Day!M11", "Refeed Day!P48"]);
  });

  it("compares all 51 cells, and every cell of a plan whose notes are not managed counts as compared with nothing", () => {
    const { read, plan } = validated(tabsOf(notes()));
    expect(DIETS.length * DAY_NOTES_CELL_ADDRESSES.size).toBe(51);
    const unmanaged = { ...plan, dayNotes: { ...plan.dayNotes, managed: false } };
    expect(dayNotesCellDiffs(unmanaged, read.sheet).differ).toHaveLength(51);
  });

  it("adds only day notes fields to a plan", () => {
    const { plan } = validated(tabsOf(notes()));
    expect(diffPlans(emptyPlan(), plan).every((c) => c.fieldPath.startsWith("dayNotes."))).toBe(true);
  });
});

describe("dayNotesPathCell", () => {
  it("maps day notes paths to their cells and nothing else", () => {
    expect(dayNotesPathCell("dayNotes.sensitivities")).toBe("High Day!M11, Low Day!M11, Refeed Day!M11");
    expect(dayNotesPathCell("dayNotes.meals.high.0.notes")).toBe("High Day!O21");
    expect(dayNotesPathCell("dayNotes.meals.low.2.water")).toBe("Low Day!P48");
    expect(dayNotesPathCell("dayNotes.meals.refeed.7.water")).toBe("Refeed Day!P103");
    for (const path of ["dayNotes.managed", "dayNotes.meals.high.8.notes", "dayNotes.meals.rest.0.notes", "dayNotes.meals.high.0.salt", "supplements.rows.0.name"]) expect(dayNotesPathCell(path)).toBeNull();
  });

  it("covers every meal cell", () => {
    const cells = DIETS.flatMap((diet) => Array.from({ length: MAX_MEALS }, (_, i) => [`dayNotes.meals.${diet}.${i}.notes`, `dayNotes.meals.${diet}.${i}.water`]).flat()).map(dayNotesPathCell);
    expect(new Set(cells)).toEqual(new Set(DIETS.flatMap((diet) => Array.from({ length: MAX_MEALS }, (_, i) => [mealNotesCell(i + 1), mealWaterCell(i + 1)].map((a1) => `${DAY_TAB[diet]}!${a1}`)).flat())));
  });
});

describe("dayNotesSaveRefusals", () => {
  const read = dayNotesFromSheet(tabsOf(notes()));
  const ok = { read, hasPlan: true, alreadyManaged: false, valid: true, diffs: { differ: [], sameText: ["High Day!O21"] }, otherChanges: 0 };

  it("allows a clean read, cells stored another way included", () => {
    expect(dayNotesSaveRefusals(ok)).toEqual([]);
  });

  it("refuses each condition on its own", () => {
    expect(dayNotesSaveRefusals({ ...ok, hasPlan: false })).toEqual([expect.stringMatching(/no saved plan/)]);
    expect(dayNotesSaveRefusals({ ...ok, alreadyManaged: true })).toEqual([expect.stringMatching(/already manages/)]);
    expect(dayNotesSaveRefusals({ ...ok, read: { ...read, problems: ["High Day!O21 holds a formula"] } })).toEqual([expect.stringMatching(/1 day notes problem\(s\)/)]);
    expect(dayNotesSaveRefusals({ ...ok, valid: false })).toEqual([expect.stringMatching(/does not validate/)]);
    expect(dayNotesSaveRefusals({ ...ok, diffs: { differ: ["High Day!O21"], sameText: [] } })).toEqual([expect.stringMatching(/1 day notes cell\(s\) would change/)]);
    expect(dayNotesSaveRefusals({ ...ok, otherChanges: 2 })).toEqual([expect.stringMatching(/2 plan field\(s\) outside day notes/)]);
  });
});
