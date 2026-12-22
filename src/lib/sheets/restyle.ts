/**
 * Restyling one plan file's nine client tabs to the plan sheets' look: the mapping in
 * `brand/brand-guide.md` "Plan sheet", and the restyle step in "For the project: the plan sheets' look". Same cells,
 * sizes, merges and words; only fills, text colours, borders, fonts, conditional colours, tab colours, a chart's
 * series colour and banding colours change, plus the two "YELLOW cells" lines, protected-range descriptions that say
 * "yellow", the spreadsheet's default font, (once its PNG is live) a logo bar on the Dashboard, and the Logbook's
 * phone layout (narrower columns, taller exercise rows, wrapped names). The coach's tabs
 * (Coaching, Coach - Food Menu, where a template still has them) are never touched.
 *
 * This module talks to Google: it reads the file, sends the plan's batches and checks what they left. The plan itself,
 * `planRestyle` (`restyle-plan.ts`), is pure: it takes one read of the file and returns what it found, what each thing
 * becomes, the requests, and everything outside the mapping (`restyle-rules.ts`). Anything unmapped stops it (no
 * requests), so a file holding a colour or font the guide doesn't cover is never half-restyled. The mapping keys on
 * today's colours, and every new colour except white is outside today's palette, so a second plan of a restyled file
 * has no requests.
 *
 * Messages name tabs, cells (A1), rules and charts, never what a cell holds.
 */
import { plural } from "../plural";
import { forEachCell } from "./a1";
import { CLIENT_TABS } from "./client-file";
import type { GoogleApi } from "./google-api-type";
import { printableError } from "./google-api";
import { rangeKey } from "./protection";
import { LOGO_URL } from "./restyle-logo";
import { type RestylePlan, planRestyle } from "./restyle-plan";
import { RESTYLE_FIELDS, type RestyleRead } from "./restyle-read";
import { RESTYLE_MAP } from "./restyle-rules";
import type { SheetsRequest } from "./sheet-write";

const SHEETS = "https://sheets.googleapis.com/v4/spreadsheets";

/** Whether the logo's PNG is live: true only on a 200 with `image/png`. Never throws. */
export async function logoUrlLive(fetchFn: typeof fetch = fetch): Promise<boolean> {
  try {
    const res = await fetchFn(LOGO_URL, { method: "HEAD", redirect: "follow" });
    return res.status === 200 && (res.headers.get("content-type") ?? "").toLowerCase().startsWith("image/png");
  } catch {
    return false;
  }
}

/**
 * The spreadsheet's default font as Rubik, so blank cells and cells added later aren't Calibri. Google's reference
 * calls `defaultFormat` read-only, so `restyleSheet` sends it first and alone and goes on if it is refused.
 */
export const DEFAULT_FONT_REQUEST: SheetsRequest = {
  updateSpreadsheetProperties: { properties: { defaultFormat: { textFormat: { fontFamily: RESTYLE_MAP.fonts.body } } }, fields: "defaultFormat.textFormat.fontFamily" },
};

export type RestyleResult = {
  plan: RestylePlan;
  applied: boolean;
  /**
   * With apply: the default-font write was taken ("set"; judged by reading the file again, so a write that timed out
   * but landed counts), refused or taken but not stored ("ignored"; either way the cells with no font of their own get
   * an explicit Rubik), or not needed ("already").
   */
  defaultFont?: "set" | "refused" | "ignored" | "already";
  /** Why Google refused the default-font write, when it did. */
  defaultFontError?: string;
  /**
   * After an apply: what a fresh plan of the file still finds to do (nothing when the restyle took), and the client-tab
   * cells whose bordered sides or border styles differ from before (colours aside), as "Tab!A1", at most
   * `BORDER_CHANGES_SHOWN`, with their count. The cell writes rewrite unchanged neighbours' borders as read, which is
   * safe only if Google reports a shared edge on both cells; this checks it did. And the client-tab protection rules
   * whose range, open ranges or editors differ from before, or that are gone or new (descriptions aside), as
   * "Tab rule N" (1-based within the tab, as `RestyleReport.protectedRanges` numbers them), with their count.
   */
  afterApply?: {
    requests: number;
    unmapped: string[];
    logo: RestylePlan["logo"];
    borderChanges: { count: number; cells: string[] };
    protectionChanges: { count: number; rules: string[] };
  };
};

const BORDER_CHANGES_SHOWN = 20;

/** Every client-tab cell's bordered sides and their styles ("top SOLID,left SOLID_MEDIUM"), by "Tab!A1". */
function borderShapes(read: RestyleRead): Map<string, string> {
  const shapes = new Map<string, string>();
  for (const sheet of read.sheets ?? []) {
    const tab = sheet.properties.title;
    if (!(CLIENT_TABS as readonly string[]).includes(tab)) continue;
    forEachCell(sheet.data, (cell, at) => {
      const sides = Object.entries(cell.userEnteredFormat?.borders ?? {})
        .filter(([, b]) => b && (b.style ?? "NONE") !== "NONE")
        .map(([side, b]) => `${side} ${b.style}`)
        .sort()
        .join(",");
      if (sides !== "") shapes.set(`${tab}!${at}`, sides);
    });
  }
  return shapes;
}

/** The cells whose border shape differs between two reads. */
function borderChanges(before: RestyleRead, after: RestyleRead): { count: number; cells: string[] } {
  const a = borderShapes(before);
  const b = borderShapes(after);
  const changed = [...new Set([...a.keys(), ...b.keys()])].filter((at) => a.get(at) !== b.get(at));
  return { count: changed.length, cells: changed.slice(0, BORDER_CHANGES_SHOWN) };
}

/** Every client-tab protection rule's range, open ranges and editors as one comparable key, by tab and rule id. */
function protectionShapes(read: RestyleRead): Map<string, { label: string; shape: string }> {
  const shapes = new Map<string, { label: string; shape: string }>();
  for (const sheet of read.sheets ?? []) {
    const tab = sheet.properties.title;
    if (!(CLIENT_TABS as readonly string[]).includes(tab)) continue;
    (sheet.protectedRanges ?? []).forEach((rule, i) => {
      const editors = rule.editors ?? {};
      const shape = JSON.stringify([
        rangeKey(rule.range ?? {}),
        rule.namedRangeId ?? "",
        rule.warningOnly ?? false,
        [...new Set((editors.users ?? []).map((u) => u.toLowerCase()))].sort(),
        [...new Set((editors.groups ?? []).map((g) => g.toLowerCase()))].sort(),
        editors.domainUsersCanEdit ?? false,
        (rule.unprotectedRanges ?? []).map(rangeKey).sort(),
      ]);
      shapes.set(`${tab}\u0000${rule.protectedRangeId ?? `#${i}`}`, { label: `${tab} rule ${i + 1}`, shape });
    });
  }
  return shapes;
}

/**
 * A batch of the restyle failed. `protectionChanged` names the client-tab protection rules (as `protectionChanges`
 * labels them, never an email) that already differed from the first read when it stopped, if a read then showed any;
 * the caller words what to do about them, since that depends on the file.
 */
export class RestyleBatchError extends Error {
  constructor(
    message: string,
    cause: unknown,
    readonly protectionChanged?: string[],
  ) {
    super(message, { cause });
    this.name = "RestyleBatchError";
  }
}

/**
 * The protection rules whose shape differs between two reads, numbered as in the first read; a rule only in the first
 * is "(gone)", one only in the second "(new)".
 */
function protectionChanges(before: RestyleRead, after: RestyleRead): { count: number; rules: string[] } {
  const a = protectionShapes(before);
  const b = protectionShapes(after);
  const changed = [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k)?.shape !== b.get(k)?.shape);
  const label = (k: string) => (a.has(k) ? (b.has(k) ? a.get(k)!.label : `${a.get(k)!.label} (gone)`) : `${b.get(k)!.label} (new)`);
  return { count: changed.length, rules: changed.map(label) };
}

/**
 * Reads one file and plans its restyle. With `apply`, and nothing unmapped: sets the default font first, on its own
 * (a refusal is recorded, not thrown), reads and plans again (so cells with no font of their own get an explicit
 * Rubik only if the default didn't take), sends the plan's batches (each all-or-nothing, so a failure part-way
 * leaves some tabs done; running it again finishes them), then reads and plans once more, which should find nothing
 * to do, and compares the borders' shape and the protection rules with the first read. Without `apply`, or when anything is unmapped, writes
 * nothing; `plan` is then the dry run.
 */
export async function restyleSheet(api: GoogleApi, fileId: string, { apply, logoLive }: { apply: boolean; logoLive: boolean }): Promise<RestyleResult> {
  const read = async () => (await api("GET", `${SHEETS}/${fileId}?fields=${encodeURIComponent(RESTYLE_FIELDS)}`)) as RestyleRead;
  const send = (requests: SheetsRequest[]) => api("POST", `${SHEETS}/${fileId}:batchUpdate`, { requests });
  const isRubik = (r: RestyleRead) => r.properties?.defaultFormat?.textFormat?.fontFamily === RESTYLE_MAP.fonts.body;
  const first = await read();
  let plan = planRestyle(first, { logoLive });
  if (!apply || plan.unmapped.length > 0) return { plan, applied: false };

  let defaultFont: NonNullable<RestyleResult["defaultFont"]> = "already";
  let defaultFontError: string | undefined;
  if (!isRubik(first)) {
    try {
      await send([DEFAULT_FONT_REQUEST]);
    } catch (e) {
      defaultFontError = printableError(e);
    }
    const fresh = await read();
    // Judged by the read: an error (a timeout, say) may still have landed, and a success may not have been stored.
    if (isRubik(fresh)) {
      defaultFont = "set";
      defaultFontError = undefined;
    } else defaultFont = defaultFontError === undefined ? "ignored" : "refused";
    plan = planRestyle(fresh, { logoLive });
    if (plan.unmapped.length > 0) return { plan, applied: defaultFont === "set", defaultFont, ...(defaultFontError === undefined ? {} : { defaultFontError }) };
  }
  const outcome = { defaultFont, ...(defaultFontError === undefined ? {} : { defaultFontError }) };
  if (plan.requests.length === 0) return { plan, applied: defaultFont === "set", ...outcome, afterApply: { requests: 0, unmapped: [], logo: plan.logo, borderChanges: { count: 0, cells: [] }, protectionChanges: { count: 0, rules: [] } } };

  for (const [i, requests] of plan.batches.entries()) {
    try {
      await send(requests);
    } catch (e) {
      // A re-run compares with its own first read, so a protection rule broken by the batches before this one is said now.
      let protectionChanged: string[] | undefined;
      try {
        const changed = protectionChanges(first, await read());
        if (changed.count > 0) protectionChanged = changed.rules;
      } catch {
        // Best effort: the batch's own error is the one to report.
      }
      throw new RestyleBatchError(`restyling failed at batch ${i + 1} of ${plan.batches.length}; ${plural(i, "batch", "batches")} before it were applied, and running the restyle again picks up where it stopped (${printableError(e)})`, e, protectionChanged);
    }
  }
  const last = await read();
  const again = planRestyle(last, { logoLive });
  return { plan, applied: true, ...outcome, afterApply: { requests: again.requests.length, unmapped: again.unmapped, logo: again.logo, borderChanges: borderChanges(first, last), protectionChanges: protectionChanges(first, last) } };
}
