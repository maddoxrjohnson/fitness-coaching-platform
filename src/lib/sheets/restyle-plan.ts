import { CLIENT_TABS } from "./client-file";
import { logbookLayoutRequests } from "./restyle-logbook";
import { ALLOW_EXTERNAL_IMAGES_REQUEST, logoPresent, logoRequests, logoUpdateRequest } from "./restyle-logo";
import type { RestyleRead } from "./restyle-read";
import { RESTYLE_MAP, isUnmapped, themeOf } from "./restyle-rules";
import { type RestyleChange, type RestyleTabReport, planTab } from "./restyle-tab";
import type { SheetsRequest } from "./sheet-write";
import { LOGBOOK_TAB } from "./training-cells";

/** The restyle of a whole file, from one read of it: what each tab, the logo bar and the Logbook need, and the batches to send. Pure. */

export type RestyleReport = {
  tabs: RestyleTabReport[];
  /** The sheet's default font today and what `restyleSheet` sets it to ("unchanged" when already Rubik). */
  defaultFont: RestyleChange;
  /** Cells on the nine tabs with a value or a fill and no font of their own. */
  absentFontCells: number;
  /** One line: what happens to those cells if Google takes the default-font write, and if it doesn't. */
  defaultFontNote: string;
  /** Protected ranges whose description says "yellow", by tab ("Daily Tracker rule 3"). */
  protectedRanges: string[];
  /** The "YELLOW cells" lines found, as "Tab!A1". */
  words: string[];
  /** Other mentions of "yellow" on the client tabs, left as they are (food names and the like). */
  otherYellow: string[];
  /**
   * The file's "Allow access" for pictures from outside Google, which the logo's `=IMAGE()` needs (without it the
   * logo shows #REF and every editor is asked to allow it): "switched on" with the logo bar, "already on", or "not
   * needed" (no logo bar). It can't be switched off again from the sheet, so only a file with the logo bar gets it.
   */
  externalImages: "switched on" | "already on" | "not needed";
  /** The logo bar holds the old sized picture formula, which the plan rewrites to fit the cell (`LOGO_FORMULA`). */
  logoUpdated: boolean;
  /**
   * The Logbook's phone layout (`RESTYLE_MAP.logbook`): "changed" when the plan sets some width, height or wrap,
   * "already" when all are as approved, "not planned" when the tab isn't the template's shape (an unmapped line says why).
   */
  logbookLayout: "changed" | "already" | "not planned";
};
/**
 * `requests` in order; `batches` the same requests cut into `spreadsheets.batchUpdate` calls of at most `BATCH_CELLS`
 * cells, never splitting a group that must land together (a chunk of cells with its runs and words; the logo bar).
 */
export type RestylePlan = { report: RestyleReport; unmapped: string[]; requests: SheetsRequest[]; batches: SheetsRequest[][]; logo: "built" | "skipped" | "present" };

/** At most this many cells per `spreadsheets.batchUpdate` (more only for one group that is bigger by itself). */
const BATCH_CELLS = 5000;

/** "yellow" as "shaded", in the same case ("Yellow" as "Shaded", "YELLOW" as "SHADED"). */
const shaded = (text: string) =>
  text.replace(/yellow/gi, (w) => (w === w.toUpperCase() ? "SHADED" : w[0] === w[0].toUpperCase() ? "Shaded" : "shaded"));

/**
 * Plans the restyle of one file from one read (`RESTYLE_FIELDS`). Pure. `logoLive` says whether the logo's PNG
 * answers (see `logoUrlLive`): the Dashboard's logo bar is built only then, and is "present" when Dashboard A1
 * already holds its formula. When `unmapped` is not empty, `requests` is.
 *
 * A cell with no font of its own shows the sheet's default font (the read's `defaultFormat`): when that is Rubik it
 * needs nothing; otherwise (a dry run before the default-font write, or Google refused or ignored it) a cell with a
 * value or a fill is mapped as that font, an explicit Rubik. `restyleSheet` tries the default first (the requests
 * never hold it; see `DEFAULT_FONT_REQUEST`), so either way a second plan has nothing to do. Absent text colours
 * read as black; a cell with neither a value nor a fill keeps an absent text colour and font (there is nothing to see).
 */
export function planRestyle(read: RestyleRead, opts: { logoLive: boolean; batchCells?: number }): RestylePlan {
  const theme = themeOf(read);
  const defaultText = read.properties?.defaultFormat?.textFormat ?? {};
  const defaultSize = defaultText.fontSize ?? 10;
  const sheets = read.sheets ?? [];
  const unmapped: string[] = [];
  const units: SheetsRequest[][] = [];
  const tabs: RestyleTabReport[] = [];
  const words: string[] = [];
  const otherYellow: string[] = [];
  const protectedRanges: string[] = [];
  let logo: RestylePlan["logo"] = "skipped";
  let logoUpdated = false;
  let logbookLayout: RestyleReport["logbookLayout"] = "not planned";
  const allowed = read.properties?.importFunctionsExternalUrlAccessAllowed === true;

  for (const title of CLIENT_TABS) {
    const sheet = sheets.find((s) => s.properties.title === title);
    if (!sheet) {
      unmapped.push(`the file has no "${title}" tab`);
      continue;
    }
    const plan = planTab(sheet, theme, defaultText.fontFamily, defaultSize);
    tabs.push(plan.report);
    unmapped.push(...plan.misses.list());
    units.push(...plan.units);
    words.push(...plan.words);
    otherYellow.push(...plan.otherYellow);

    (sheet.protectedRanges ?? []).forEach((rule, i) => {
      if (rule.description === undefined || !/yellow/i.test(rule.description)) return;
      protectedRanges.push(`${title} rule ${i + 1}`);
      // Google empties a rule's unprotectedRanges when the fields mask names only the description (found when it
      // locked a client's open cells), so a rule with open ranges sends them back as read with both fields named.
      const open = rule.unprotectedRanges ?? [];
      const description = shaded(rule.description);
      units.push([
        open.length > 0
          ? { updateProtectedRange: { protectedRange: { protectedRangeId: rule.protectedRangeId, description, unprotectedRanges: open }, fields: "description,unprotectedRanges" } }
          : { updateProtectedRange: { protectedRange: { protectedRangeId: rule.protectedRangeId, description }, fields: "description" } },
      ]);
    });

    if (title === "Dashboard") {
      const present = logoPresent(plan.cells);
      if (present) {
        logo = "present";
        logoUpdated = present === "outdated";
        // As with a built bar, the access lands first, in the same batch as the picture's new formula.
        const unit = [...(allowed ? [] : [ALLOW_EXTERNAL_IMAGES_REQUEST]), ...(logoUpdated ? [logoUpdateRequest(sheet.properties.sheetId)] : [])];
        if (unit.length > 0) units.push(unit);
      }
      else if (opts.logoLive) {
        const bar = logoRequests(sheet, plan.cells);
        if (isUnmapped(bar)) unmapped.push(`${title}: ${bar.unmapped}`);
        else {
          logo = "built";
          // The access goes in the bar's own group, first, so the picture never lands without it.
          units.push(allowed ? bar : [ALLOW_EXTERNAL_IMAGES_REQUEST, ...bar]);
        }
      }
    }

    if (title === LOGBOOK_TAB) {
      const layout = logbookLayoutRequests(sheet, plan.cells);
      if (isUnmapped(layout)) unmapped.push(`${title}: ${layout.unmapped}`);
      else {
        logbookLayout = layout.length > 0 ? "changed" : "already";
        // Its own group: sizes and the names' wrap only, apart from the cell writes.
        if (layout.length > 0) units.push(layout);
      }
    }
  }

  const font = defaultText.fontFamily;
  // Cells with no font of their own show the default: without it they can't be mapped.
  if (font === undefined) unmapped.push("the file's default font is unknown (the read has no defaultFormat font)");
  const rubik = font === RESTYLE_MAP.fonts.body;
  const defaultFont: RestyleChange = { from: font ?? "none", to: rubik ? "unchanged" : RESTYLE_MAP.fonts.body, count: 1 };
  const absentFontCells = tabs.reduce((n, t) => n + t.absentFontCells, 0);
  const defaultFontNote = rubik
    ? `default font Rubik: ${absentFontCells} cells with no font of their own already show Rubik`
    : `default font ${font ?? "none"} -> Rubik: if Google takes it, ${absentFontCells} cells with no font of their own are left as they are; if not, those ${absentFontCells} get Rubik written`;

  // A stopped plan builds no bar, so the access follows the logo it reports, not the one it would have built.
  const shownLogo: RestylePlan["logo"] = unmapped.length > 0 && logo === "built" ? "skipped" : logo;
  const externalImages: RestyleReport["externalImages"] = shownLogo === "skipped" ? "not needed" : allowed ? "already on" : "switched on";
  const report: RestyleReport = { tabs, defaultFont, absentFontCells, defaultFontNote, protectedRanges, words, otherYellow, externalImages, logoUpdated, logbookLayout };
  if (unmapped.length > 0) return { report, unmapped, requests: [], batches: [], logo: shownLogo };
  return { report, unmapped, requests: units.flat(), batches: restyleBatches(units, opts.batchCells), logo };
}

/** How many cells a request writes (an `updateCells`), for cutting the requests into batches; 1 for anything else. */
const cellsIn = (r: SheetsRequest) => {
  const rows = (r.updateCells as { rows?: { values?: unknown[] }[] } | undefined)?.rows;
  return rows ? rows.reduce((n, row) => n + (row.values?.length ?? 0), 0) : 1;
};

/** Groups of requests in batches of at most `limit` cells, in order; a group is never split (one too big goes alone). */
export function restyleBatches(units: readonly (readonly SheetsRequest[])[], limit = BATCH_CELLS): SheetsRequest[][] {
  const batches: SheetsRequest[][] = [];
  let size = Infinity;
  for (const unit of units) {
    const n = unit.reduce((sum, r) => sum + cellsIn(r), 0);
    if (size + n > limit) {
      batches.push([]);
      size = 0;
    }
    batches.at(-1)!.push(...unit);
    size += n;
  }
  return batches;
}
