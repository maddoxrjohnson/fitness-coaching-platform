import { describe, expect, it } from "vitest";
import { quoted } from "./a1";
import { COACHING_TAB, FOOD_MENU_TAB } from "./client-file";
import type { GoogleApi } from "./google-api-type";
import type { ClientTab } from "./protection";
import { checkClientFile, clientFileMeta, errorCells, fileStateProblems, hiddenRowProblems, lostReferenceFormulas, verifyDraft } from "./sheet-check";
import { type FakeCell, appProtectionRule, managedFormulaCells, readGrid, readRowVisibility, renderCell } from "./test-grid";

/** The config tab of files made by the superseded Plan-tab pipeline; a client file may not have it. */
const PLAN_TAB = "Plan";
const checkInDay = '=IF(("Monday")="","",("Monday"))';
const writes = { Dashboard: { I5: { formula: checkInDay } }, "High Day": { C21: "Rice", D21: 200, E21: "g" } };
/** The account the fakes' token acts as, which owns every file they make. */
const OWNER = "owner@example.com";

const tabs = ["Dashboard", "Daily Tracker", "High Day", "Low Day", "Training Plan", "Logbook", "Supplements", "Refeed Day", "Food Swaps"];
const back: Record<string, FakeCell> = { "'Dashboard'!I5": { formula: checkInDay }, "'High Day'!C21": "Rice", "'High Day'!D21": 200, "'High Day'!E21": "g" };
type Over = {
  titles?: string[]; unprotected?: string; warnOnly?: boolean; timeZone?: string; locale?: string; noLocale?: boolean; shown?: unknown[][]; preparedShown?: unknown[][];
  back?: Record<string, FakeCell>; permissions?: unknown[]; rules?: Record<string, unknown>;
};
/**
 * A fake Google holding one client file (and, under "/prep/", the prepared template): `back` is what its cells hold,
 * by key, answered by render option (a formula cell gives its text for FORMULA and a computed stand-in otherwise);
 * `shown`/`preparedShown` are what every whole-tab read shows. Each client tab has the app's protection (see
 * `appProtectionRule`), owned by `OWNER`, unless `unprotected` or `warnOnly` say otherwise.
 */
const fakeFile = (over: Over = {}): GoogleApi => async (_m, url) => {
  if (url.includes("/permissions")) return { permissions: over.permissions ?? [{ type: "user", role: "owner", emailAddress: OWNER }] };
  if (url.includes("fields=owners")) return { owners: [{ emailAddress: OWNER, me: true }] };
  if (!url.includes("values:batchGet")) {
    return {
      properties: { timeZone: over.timeZone ?? "Etc/UTC", ...(over.noLocale ? {} : { locale: over.locale ?? "en_US" }) },
      sheets: (over.titles ?? tabs).map((title, i) => ({
        properties: { sheetId: i, title },
        protectedRanges: title === over.unprotected ? [] : [{ ...(tabs.includes(title) ? appProtectionRule({ sheetId: i, title: title as ClientTab }, OWNER) : { range: { sheetId: i } }), warningOnly: over.warnOnly }],
        ...(url.includes("includeGridData") && title === "High Day" ? over.rules : {}),
      })),
    };
  }
  const query = new URL(url).searchParams;
  const render = query.get("valueRenderOption");
  return {
    valueRanges: query.getAll("ranges").map((r) => {
      if (!r.includes("!")) return { values: (url.includes("/prep/") ? over.preparedShown : over.shown) ?? [] };
      return { values: readGrid(r, (k) => renderCell((over.back ?? back)[k], render)) };
    }),
  };
};
/** Wraps a fake so the values reads it gets are listed as "<render> <range>", and its metadata reads counted. */
function spied(api: GoogleApi) {
  const asked: string[] = [];
  const seen = { metaReads: 0 };
  const spy: GoogleApi = async (m, url, body) => {
    if (url.includes("values:batchGet")) {
      const query = new URL(url).searchParams;
      asked.push(...query.getAll("ranges").map((r) => `${query.get("valueRenderOption")} ${r}`));
    } else if (!url.includes("/permissions") && !url.includes("fields=owners")) seen.metaReads++;
    return api(m, url, body);
  };
  return { spy, asked, seen };
}

describe("verifyDraft", () => {
  const verify = (over: Over = {}) => verifyDraft(fakeFile(over), "x", writes, "prep", ["bot@example.com"]);

  it("passes when the tabs, protection, time zone, locale, read-back and sharing all match", async () => {
    expect(await verify()).toEqual([]);
  });

  it("reports an extra Food Menu, a Plan tab, a missing client tab, an unprotected tab and a wrong read-back", async () => {
    expect(await verify({ titles: [...tabs.slice(0, 8), PLAN_TAB, FOOD_MENU_TAB], unprotected: "High Day", back: { ...back, "'High Day'!D21": 201 } })).toEqual([
      'missing tab "Food Swaps"',
      'unexpected tab "Plan"',
      `unexpected tab "${FOOD_MENU_TAB}"`,
      'tab "High Day" is not protected',
      "High Day!D21 reads back 201 but 200 was written",
    ]);
  });

  it("reads each tab with value cells back as one range, catches a value that landed in the wrong cell, and reads a tab with only formulas back as typed", async () => {
    const { spy, asked } = spied(fakeFile({ back: { ...back, "'High Day'!D21": undefined, "'High Day'!D22": 200 } }));
    const problems = await verifyDraft(spy, "x", writes, "prep", ["bot@example.com"]);
    expect(problems).toEqual([`High Day!D21 reads back "" but 200 was written`]);
    // High Day was sent no formula, so it is read once, as values; the Dashboard was sent only a formula, so it is read as values and as typed.
    expect(asked.filter((r) => r.includes("!"))).toEqual(["UNFORMATTED_VALUE 'Dashboard'!I5:I5", "UNFORMATTED_VALUE 'High Day'!C21:E21", "FORMULA 'Dashboard'!I5:I5"]);
  });

  it("reports warning-only protection, a wrong time zone and a wrong or missing locale", async () => {
    expect(await verify({ warnOnly: true, timeZone: "America/New_York", locale: "de_DE" })).toEqual([
      "the file time zone is America/New_York, not Etc/UTC",
      "the file locale is de_DE, not en_US",
      ...tabs.map((t) => `tab "${t}" is only warning-protected`),
    ]);
    expect(await verify({ noLocale: true })).toEqual(["the file locale is undefined, not en_US"]);
  });

  it("refuses a Plan tab and reads nothing on it", async () => {
    const { spy, asked } = spied(fakeFile({ titles: [...tabs, PLAN_TAB] }));
    expect(await verifyDraft(spy, "x", writes, "prep", ["bot@example.com"])).toEqual(['unexpected tab "Plan"']);
    expect(asked.filter((r) => r.includes("'Plan'!"))).toEqual([]);
  });

  it("reports a formula that reads back different from the one written, or not at all", async () => {
    expect(await verify({ back: { ...back, "'Dashboard'!I5": { formula: '=IF(("Tuesday")="","",("Tuesday"))' } } })).toEqual([
      `Dashboard!I5 reads back ${JSON.stringify('=IF(("Tuesday")="","",("Tuesday"))')} but the formula ${JSON.stringify(checkInDay)} was written`,
    ]);
    // The formula's result typed in as a value, and an empty cell.
    expect(await verify({ back: { ...back, "'Dashboard'!I5": "Monday" } })).toEqual([`Dashboard!I5 reads back "Monday" but the formula ${JSON.stringify(checkInDay)} was written`]);
    expect(await verify({ back: { ...back, "'Dashboard'!I5": undefined } })).toEqual([`Dashboard!I5 reads back undefined but the formula ${JSON.stringify(checkInDay)} was written`]);
  });

  it("reports validation and conditional formats that read the Food Menu, a missing tab or a lost reference, and leaves good ones", async () => {
    const rule = (value: string) => ({ dataValidation: { condition: { type: "ONE_OF_RANGE", values: [{ userEnteredValue: value }] } } });
    const rules = {
      data: [{ startRow: 20, startColumn: 2, rowData: [{ values: [rule(`=${quoted(FOOD_MENU_TAB)}!$A$6:$A$21`)] }, { values: [rule("=Supplements!A1:A3")] }, { values: [rule("=#REF!")] }, { values: [rule("='Gone'!A1:A3")] }] }],
      conditionalFormats: [{ ranges: [{ sheetId: 2, startRowIndex: 0, endRowIndex: 1 }], booleanRule: { condition: { values: [{ userEnteredValue: '=INDIRECT("Coaching!A1")>0' }] } } }],
    };
    expect(await verify({ rules })).toEqual([
      'data validation that reads a missing tab, the Food Menu or a lost reference on "High Day" (3 cells): C21, C23, C24',
      'conditional format 1 on "High Day" (1:1) reads a missing tab, the Food Menu or a lost reference',
    ]);
  });

  it("ignores error values the prepared template already showed and flags new ones", async () => {
    const known = [["ok", "#N/A"]];
    expect(await verify({ shown: known, preparedShown: known })).toEqual([]);
    const fresh = await verify({ shown: [["ok", "#N/A", "#VALUE!"]], preparedShown: known });
    expect(fresh).toHaveLength(tabs.length);
    expect(fresh[0]).toContain("R1C3=#VALUE!");
  });

  it("flags #REF! even where the prepared template already showed an error in that cell", async () => {
    const problems = await verify({ shown: [["#REF!"]], preparedShown: [["#N/A"]] });
    expect(problems).toHaveLength(tabs.length);
    expect(problems[0]).toContain("R1C1=#REF!");
  });

  it("flags a file shared with anyone but the owner and the allowed accounts", async () => {
    expect(await verify({ permissions: [{ type: "user", role: "owner", emailAddress: "owner@example.com" }, { type: "user", role: "writer", emailAddress: "bot@example.com" }] })).toEqual([]);
    expect(await verify({ permissions: [{ type: "user", role: "owner", emailAddress: "owner@example.com" }, { type: "anyone", role: "reader" }, { type: "user", role: "writer", emailAddress: "client@example.com" }] })).toEqual([
      "the file is shared with anyone (reader)",
      "the file is shared with client@example.com (writer)",
    ]);
  });
});

describe("checkClientFile", () => {
  const baseline = { errors: new Set<string>(), from: "the sheet before" };
  // A day tab gets formulas and plain values side by side.
  const mixed = { "High Day": { C3: { formula: "=3" }, C21: "Rice", C22: "=1+1", D21: 200 } };
  const held: Record<string, FakeCell> = { "'High Day'!C3": { formula: "=3" }, "'High Day'!C21": "Rice", "'High Day'!C22": "=1+1", "'High Day'!D21": 200 };

  it("reads the metadata once, the values once and, as typed, every written cell of a tab that was sent formulas", async () => {
    const { spy, asked, seen } = spied(fakeFile({ back: held }));
    expect(await checkClientFile(spy, "x", mixed, baseline, { owner: OWNER })).toEqual([]);
    expect(seen.metaReads).toBe(1);
    expect(asked.filter((r) => r.includes("!"))).toEqual(["UNFORMATTED_VALUE 'High Day'!C3:D22", "FORMULA 'High Day'!C3:D22"]);
  });

  it("reports a formula that was stored as text: it reads back as typed like the formula, but its value is its own text", async () => {
    expect(await checkClientFile(fakeFile({ back: { ...held, "'High Day'!C3": "=3" } }), "x", mixed, baseline, { owner: OWNER })).toEqual(["High Day!C3 holds the formula as text, not as a formula"]);
  });

  it("reports a plain value that reads back as a formula, even one that shows the value written, but not text that was written starting with =", async () => {
    expect(await checkClientFile(fakeFile({ back: { ...held, "'High Day'!C21": { formula: '="Rice"', value: "Rice" } } }), "x", mixed, baseline, { owner: OWNER })).toEqual([
      `High Day!C21 reads back the formula ${JSON.stringify('="Rice"')} but the plain value "Rice" was written`,
    ]);
    expect(await checkClientFile(fakeFile({ back: { ...held, "'High Day'!D21": { formula: "=100+100", value: 200 } } }), "x", mixed, baseline, { owner: OWNER })).toEqual([
      'High Day!D21 reads back the formula "=100+100" but the plain value 200 was written',
    ]);
  });

  it("does not ask for a formula cell's computed value to match anything", async () => {
    // D21's formula sits inside the value cells' range (C21:E21): the values read shows its stand-in, which is not compared.
    const writes = { "High Day": { C21: "Rice", D21: { formula: "=2" }, E21: "g" } };
    const cells: Record<string, FakeCell> = { "'High Day'!C21": "Rice", "'High Day'!D21": { formula: "=2" }, "'High Day'!E21": "g" };
    expect(await checkClientFile(fakeFile({ back: cells }), "x", writes, baseline, { owner: OWNER })).toEqual([]);
  });

});

describe("hiddenRowProblems", () => {
  const rows = [{ tab: "Training Plan", first: 78, last: 89 }, { tab: "Logbook", first: 69, last: 80 }];
  const answering = (answer: unknown) => {
    const urls: string[] = [];
    const api: GoogleApi = async (_method, url) => (urls.push(url), answer);
    return { api, urls };
  };

  it("makes no call when there are no rows to check", async () => {
    const { api, urls } = answering({});
    expect(await hiddenRowProblems(api, "file", [])).toEqual([]);
    expect(urls).toEqual([]);
  });

  it("asks once, for column A of each span and row properties only, and passes when every row is shown", async () => {
    const urls: string[] = [];
    const api: GoogleApi = async (_method, url) => (urls.push(url), readRowVisibility(url, () => false));
    expect(await hiddenRowProblems(api, "file", rows)).toEqual([]);
    expect(urls).toHaveLength(1);
    const query = new URL(urls[0]).searchParams;
    expect(query.getAll("ranges")).toEqual(["'Training Plan'!A78:A89", "'Logbook'!A69:A80"]);
    expect(query.get("fields")).toBe("sheets(properties(title),data(startRow,rowMetadata(hiddenByUser)))");
  });

  it("reports a span with one hidden row, and no other", async () => {
    const api: GoogleApi = async (_method, url) => readRowVisibility(url, (tab, row) => tab === "Logbook" && row === 80);
    expect(await hiddenRowProblems(api, "file", rows)).toEqual(["Logbook rows 69-80 are still hidden"]);
  });

  it("does not pass a span the read says nothing or too little about", async () => {
    const short = { sheets: [{ properties: { title: "Training Plan" }, data: [{ startRow: 77, rowMetadata: Array.from({ length: 11 }, () => ({})) }] }] };
    expect(await hiddenRowProblems(answering(short).api, "file", rows)).toEqual([
      "Training Plan rows 78-89: the read did not say whether they are shown",
      "Logbook rows 69-80: the read did not say whether they are shown",
    ]);
    expect(await hiddenRowProblems(answering({}).api, "file", rows)).toHaveLength(2);
  });
});

describe("clientFileMeta", () => {
  it("gives the titles, the sheet ids by title, each tab's protection and conditional formats, and the metadata problems from one read", async () => {
    const { spy, asked, seen } = spied(fakeFile({ titles: [...tabs, COACHING_TAB], unprotected: COACHING_TAB }));
    const meta = await clientFileMeta(spy, "x");
    expect(meta).toEqual({
      titles: [...tabs, COACHING_TAB],
      tabIds: Object.fromEntries([...tabs, COACHING_TAB].map((t, i) => [t, i])),
      protection: [...tabs, COACHING_TAB].map((title, i) => ({ sheetId: i, title, rules: title === COACHING_TAB ? [] : [{ ...appProtectionRule({ sheetId: i, title: title as ClientTab }, OWNER), warningOnly: undefined }] })),
      conditionalFormats: Object.fromEntries([...tabs, COACHING_TAB].map((t) => [t, []])),
      problems: ['unexpected tab "Coaching"'],
    });
    expect(seen.metaReads).toBe(1);
    expect(asked).toEqual([]);
  });

  it("asks for each rule's id, range, warning flag, editors, open ranges and description, and the conditional formats, and refuses nothing for protection", async () => {
    const urls: string[] = [];
    const api: GoogleApi = async (m, url, body) => (urls.push(url), fakeFile({ unprotected: "Logbook", warnOnly: true })(m, url, body));
    expect((await clientFileMeta(api, "x")).problems).toEqual([]);
    expect(new URL(urls[0]).searchParams.get("fields")).toBe("properties(timeZone,locale),sheets(properties(sheetId,title,hidden),protectedRanges(protectedRangeId,range,namedRangeId,warningOnly,editors,unprotectedRanges,description),conditionalFormats)");
  });
});

describe("fileStateProblems", () => {
  const managed = Object.fromEntries(managedFormulaCells());

  it("passes a file with the nine client tabs and a formula in every managed cell, reading each tab that has them as typed, once", async () => {
    const { spy, asked, seen } = spied(fakeFile({ back: managed }));
    expect(await fileStateProblems(spy, "x")).toEqual([]);
    expect(seen.metaReads).toBe(1);
    expect(asked).toEqual(["'Dashboard'!A2:AB53", "'Daily Tracker'!A3:J421", "'High Day'!C1:Z96", "'Low Day'!C1:Z96", "'Refeed Day'!C1:Z96", "'Training Plan'!A1:N92", "'Logbook'!NH1:NH7"].map((r) => `FORMULA ${r}`));
  });

  it("uses metadata the caller has already read", async () => {
    const { spy, seen } = spied(fakeFile({ back: managed }));
    const meta = await clientFileMeta(spy, "x");
    expect(await fileStateProblems(spy, "x", { meta })).toEqual([]);
    expect(seen.metaReads).toBe(1);
  });

  it("reports each managed cell that is empty or holds a plain value, without quoting it", async () => {
    expect(await fileStateProblems(fakeFile({ back: { ...managed, "'Dashboard'!I5": "Monday", "'Daily Tracker'!J13": 0, "'Training Plan'!N7": undefined, "'Logbook'!NH1": "" } }), "x")).toEqual([
      "Dashboard!I5 must hold a formula the app manages but holds a plain value",
      "Daily Tracker!J13 must hold a formula the app manages but holds a plain value",
      "Training Plan!N7 must hold a formula the app manages but is empty",
      "Logbook!NH1 must hold a formula the app manages but is empty",
    ]);
  });

  it("refuses a Plan tab, and skips the managed cells of a tab the file lacks", async () => {
    const { spy, asked } = spied(fakeFile({ titles: [...tabs.filter((t) => t !== "Logbook"), PLAN_TAB], back: managed }));
    expect(await fileStateProblems(spy, "x")).toEqual(['missing tab "Logbook"', 'unexpected tab "Plan"']);
    expect(asked.some((r) => r.includes("'Logbook'") || r.includes("'Plan'"))).toBe(false);
  });

});

describe("errorCells", () => {
  it("keys errors by tab, position and error, and quotes tab names with apostrophes", async () => {
    const asked: string[] = [];
    const a: GoogleApi = async (_m, url) => {
      if (!url.includes("values:batchGet")) return { sheets: [{ properties: { sheetId: 1, title: COACHING_TAB } }, { properties: { sheetId: 2, title: "Coach's Notes" } }] };
      asked.push(...[...url.matchAll(/ranges=([^&]+)/g)].map((m) => decodeURIComponent(m[1])));
      return { valueRanges: [{ values: [["x", "#N/A"]] }, { values: [] }] };
    };
    expect([...(await errorCells(a, "id"))]).toEqual(["Coaching!R1C2=#N/A"]);
    expect(asked).toEqual(["'Coaching'", "'Coach''s Notes'"]);
  });

  it("reads no metadata when the tab titles are passed in", async () => {
    const urls: string[] = [];
    const a: GoogleApi = async (_m, url) => {
      urls.push(url);
      return { valueRanges: [{ values: [["#DIV/0!"]] }, { values: [] }] };
    };
    expect([...(await errorCells(a, "id", ["Dashboard", "Logbook"]))]).toEqual(["Dashboard!R1C1=#DIV/0!"]);
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain("values:batchGet");
  });

  it("counts only a whole-cell error value, not free text that starts like one", async () => {
    const a: GoogleApi = async (_m, url) => {
      if (!url.includes("values:batchGet")) return { sheets: [{ properties: { sheetId: 1, title: PLAN_TAB } }] };
      return { valueRanges: [{ values: [["#N/A this week", "#N/A", "#REF! fixed"]] }] };
    };
    expect([...(await errorCells(a, "id"))]).toEqual(["Plan!R1C2=#N/A"]);
  });
});

describe("lostReferenceFormulas", () => {
  it("names each formula that holds #REF! outside a text literal, by address only, reading each tab whole as typed", async () => {
    const cells: Record<string, FakeCell> = {
      "'Dashboard'!B2": { formula: '=IFERROR(#REF!+1,"")', value: "" },
      "'Dashboard'!B3": { formula: '=IF(A1="","#REF! is fine in text",A1)' },
      "'Dashboard'!B4": "#REF! typed as text",
      "'Low Day'!K30": { formula: "=SUM(#REF!)", value: "#REF!" },
    };
    const asked: string[] = [];
    const api: GoogleApi = async (_m, url) => {
      const query = new URL(url).searchParams;
      asked.push(...query.getAll("ranges").map((r) => `${query.get("valueRenderOption")} ${r}`));
      return { valueRanges: query.getAll("ranges").map((r) => ({ values: readGrid(`${r}!A1:L40`, (k) => renderCell(cells[k], query.get("valueRenderOption"))) })) };
    };
    expect(await lostReferenceFormulas(api, "x", ["Dashboard", "Low Day"])).toEqual([
      "Dashboard!B2 holds a formula with a lost reference (#REF!)",
      "Low Day!K30 holds a formula with a lost reference (#REF!)",
    ]);
    expect(asked).toEqual(["FORMULA 'Dashboard'", "FORMULA 'Low Day'"]);
  });
});
