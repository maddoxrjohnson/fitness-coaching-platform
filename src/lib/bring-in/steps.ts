import { desc, eq } from "drizzle-orm";
import { clients, planVersions } from "../../db/schema";
import type { Db } from "../../db/types";
import { isUuid } from "../checkins/checkin-view";
import { localDate } from "../checkins/schedule";
import { getSchedule } from "../checkins/schedule-store";
import { getClientDetail, getSeasoningBlocks, listFoods } from "../dashboard/queries";
import { assertSeasoningBlocks, seasoningSetOf } from "../foodbank/seasoning";
import { buildFoodBank } from "../nutrition/calc";
import { diffPlans } from "../plan/diff";
import { PlanExists, savePlan } from "../plan/save";
import { DIETS, type DietKey, type Plan, WEEKDAYS, withDefaults } from "../plan/types";
import { validatePlan } from "../plan/validate";
import { HistoryImportError, checkCoachingHistoryImport, historyWarnings, parseCoachingHistory, planWithWater, saveCoachingHistory } from "../sheets/coaching-history";
import { convertClientSheet, convertSheetCopy, dbBackupWriter, isConvertedFile, lostReferencesShowing, printableProblem, readConversionInput, trialCopyFolder } from "../sheets/convert-apply";
import { conversionFindings } from "../sheets/convert-in-place";
import { DASHBOARD_CELL_ADDRESSES, type ClientContact } from "../sheets/dashboard-cells";
import { DASHBOARD_READ_FIELDS, DASHBOARD_READ_RANGE, type DashboardReadResponse, dashboardCellDiffs, dashboardFromSheet, dashboardLayoutProblems, dashboardPathCell, dashboardSaveRefusals, dashboardTabFromResponse } from "../sheets/dashboard-read";
import { SENSITIVITIES_CELL } from "../sheets/day-notes-cells";
import { DAY_NOTES_READ_FIELDS, DAY_NOTES_READ_RANGES, type DayNotesReadResponse, dayNotesCellDiffs, dayNotesFromSheet, dayNotesLayoutProblems, dayNotesPathCell, dayNotesSaveRefusals, dayNotesTabsFromResponse } from "../sheets/day-notes-read";
import { DAY_TAB } from "../sheets/day-tab-cells";
import type { GoogleApi } from "../sheets/google-api-type";
import { type GoogleSettings, GoogleTokenExpired, printableError } from "../sheets/google-api";
import { clientFileWritesFor, setupCellsLeftOut } from "../sheets/make-draft";
import { type Grid, compareWithSheet, isBlankVegUnit, layoutProblems, planFromSheet, planReadRanges, saveRefusals } from "../sheets/sheet-plan-read";
import { STANDARD_TEXTS_READ_FIELDS, STANDARD_TEXTS_READ_RANGES, type StandardTextsReadResponse, standardTextsCellDiffs, standardTextsFromSheet, standardTextsLayoutProblems, standardTextsPathCell, standardTextsSaveRefusals, standardTextsTabsFromResponse } from "../sheets/standard-texts-read";
import { SUPPLEMENTS_TAB, supplementCell } from "../sheets/supplement-cells";
import { SUPPLEMENTS_READ_FIELDS, SUPPLEMENTS_READ_RANGE, type SupplementsReadResponse, supplementCellDiffs, supplementPathCell, supplementsFromSheet, supplementsLayoutProblems, supplementsSaveRefusals, supplementsTabFromResponse } from "../sheets/supplements-read";
import { TRACKER_RANGE, parseTrackerRows } from "../sheets/tracker";
import { TRAINING_TAB } from "../sheets/training-cells";
import { type BringInState, type SheetPart, bringInState } from "./state";
import { TRAINING_READ_FIELDS, TRAINING_READ_RANGE, type TrainingReadResponse, hiddenBlocksToShow, trainingCellDiffs, trainingFromSheet, trainingLayoutProblems, trainingPathCell, trainingSaveRefusals, trainingTabFromResponse } from "../sheets/training-read";

/**
 * The one-time steps that bring an existing client's hand-built sheet into the app, in the order the Bring in sheet
 * page runs them: read the plan (saved as plan v1), import the coaching history, convert the sheet (a check, a trial
 * on a private copy, then the conversion itself), and take over each hand-typed part (training, supplements, day notes,
 * Dashboard details, standard texts). Each began as a standalone script (since removed); the checks, refusals and
 * wording are theirs, run here on the database and Google connection the caller passes (the server's, for the page). A
 * step that writes takes a `mode`: "check" reads and writes nothing; "save" runs every check again and writes only if
 * none refuses, so a sheet changed after its Check is refused, not saved.
 *
 * Results are plain data for the coach's own page and say what the scripts printed: mostly counts, cell addresses and
 * the app's own messages, never a client's name, contact details or the client's file id. The plan read, as its script
 * did, also shows the app's and the sheet's value of each computed cell that differs (cut short) and the name of a food
 * the food bank does not know; the trial copy's own link is given for the coach to open and trash it.
 *
 * Each step first refuses when it is out of turn (`bringInState`: the step before it not done, or this one done
 * already), before any Google sign-in, and so do most of the other database refusals; a few (a plan read with the
 * client's plan saved meanwhile, the history import's refusals that depend on the sheet) come after the read. An
 * expired or missing Google connection (`GoogleTokenExpired`) and any unexpected error are thrown for the caller, which
 * shows `printableError`.
 */

export type StepMode = "check" | "save";

export type StepResult = {
  /** For a check: nothing found would refuse the save. For a save, the trial copy or the conversion: it was done. */
  ok: boolean;
  /** The outcome in a sentence: what a save would do or did, or why nothing was written. */
  message: string;
  /** The report, line by line, as the script printed it, but for the items listed in `problems` and `warnings`. */
  lines: string[];
  counts: Record<string, number>;
  /** What stops the save (or the conversion's blockers), by cell address where there is one. */
  problems: string[];
  warnings: string[];
};

type Connect = () => Promise<GoogleApi>;

const SHEETS = "https://sheets.googleapis.com/v4/spreadsheets";
const SHOW = 25;
const listed = (items: readonly string[]) => `${items.slice(0, SHOW).join(", ")}${items.length > SHOW ? `, and ${items.length - SHOW} more` : ""}`;
/** Sheet values are shown short, so typed text never runs on. */
const short = (v: unknown) => {
  const t = JSON.stringify(v) ?? String(v);
  return t.length > 24 ? `${t.slice(0, 21)}...` : t;
};
const GONE = "That client no longer exists.";
const NO_SHEET = "This client has no linked sheet.";
const ALREADY_CONVERTED = "This sheet is already converted; press Update sheet.";
const IMPORT_HISTORY_FIRST = "Import the coaching history first: converting deletes the Coaching tab it is read from.";

/** A step's report as it is built up, line by line. */
class Report {
  lines: string[] = [];
  counts: Record<string, number> = {};
  problems: string[] = [];
  warnings: string[] = [];
  line(text: string) {
    this.lines.push(text);
  }
  done(ok: boolean, message: string): StepResult {
    return { ok, message, lines: this.lines, counts: this.counts, problems: this.problems, warnings: this.warnings };
  }
  /** Not ok, with `message` as the reason and, when there are no others, the one problem. */
  refuse(message: string): StepResult {
    if (this.problems.length === 0) this.problems.push(message);
    return this.done(false, message);
  }
}

const refused = (message: string): StepResult => new Report().refuse(message);

/** The client and their linked sheet, or the refusal. */
async function linkedClient(db: Db, clientId: string) {
  if (!isUuid(clientId)) return { ok: false as const, message: GONE };
  const [client] = await db.select().from(clients).where(eq(clients.id, clientId)).limit(1);
  if (!client) return { ok: false as const, message: GONE };
  if (!client.sheetFileId) return { ok: false as const, message: NO_SHEET };
  return { ok: true as const, client, fileId: client.sheetFileId };
}

/**
 * Whether the step may run now, from `bringInState`: null when it may, otherwise the refusal (no such client, no linked
 * sheet, or what `rule` says: the step to do first, or that this one is done).
 */
async function outOfTurn(db: Db, clientId: string, rule: (state: BringInState) => string | null): Promise<string | null> {
  const state = await bringInState(db, clientId);
  if (!state) return GONE;
  if (!state.sheetLinked.done) return NO_SHEET;
  return rule(state);
}

/** The food bank's names and the TSP table, as the plan editor validates against. */
async function knownFoodsAndTsp(db: Db) {
  const foods = await listFoods(db);
  const blocks = await getSeasoningBlocks(db);
  return { foods, blocks, knownFoods: new Set(foods.map((f) => f.name.toLowerCase())), knownTsp: new Map(blocks.tspOptions.map((o) => [o.label.toLowerCase(), o.label])) };
}

const batchGetQuery = (ranges: readonly string[]) => {
  const query = new URLSearchParams({ majorDimension: "ROWS", valueRenderOption: "UNFORMATTED_VALUE", dateTimeRenderOption: "SERIAL_NUMBER" });
  for (const r of ranges) query.append("ranges", r);
  return query;
};

/**
 * Reads the plan tabs of the linked sheet (the coach tab, Coaching or Plan, and the three day tabs), rebuilds the plan
 * the app would hold, validates it against the food bank and compares every cell the app would compute with the
 * sheet's own (scripts/plan-read-dry-run.ts). Saving needs the layout to match, nothing failing to read, a valid plan,
 * no computed number differing (but for the unit of a fully blank Veg row) and no saved plan yet; it saves plan v1.
 * The sheet is never written. Two Google GETs.
 */
export async function readPlan(db: Db, connect: Connect, clientId: string, mode: StepMode): Promise<StepResult> {
  const turn = await outOfTurn(db, clientId, (s) => (s.planRead.done ? "The plan is already read: this client has a saved plan." : null));
  if (turn) return refused(turn);
  const found = await linkedClient(db, clientId);
  if (!found.ok) return refused(found.message);
  const { foods, blocks, knownFoods, knownTsp } = await knownFoodsAndTsp(db);
  if (!foods.length) return refused("The food bank is empty.");
  try {
    assertSeasoningBlocks(blocks);
  } catch (e) {
    return refused(`The food bank's seasoning table is incomplete (${printableError(e)}).`);
  }
  const bank = buildFoodBank(foods);
  const seasoning = seasoningSetOf(blocks);

  const api = await connect();
  const r = new Report();
  const meta = (await api("GET", `${SHEETS}/${found.fileId}?fields=sheets.properties(title,hidden)`)) as { sheets?: { properties?: { title?: string; hidden?: boolean } }[] };
  const tabs = new Map((meta.sheets ?? []).map((s) => [s.properties?.title ?? "", s.properties?.hidden === true]));
  const planTab = tabs.has("Coaching") ? "Coaching" : tabs.has("Plan") ? "Plan" : null;
  if (!planTab) return r.refuse("The file has neither a Coaching nor a Plan tab.");
  for (const d of DIETS) if (!tabs.has(DAY_TAB[d])) return r.refuse(`The file has no ${DAY_TAB[d]} tab.`);
  const hidden = new Set(DIETS.filter((d) => tabs.get(DAY_TAB[d])));

  const body = (await api("GET", `${SHEETS}/${found.fileId}/values:batchGet?${batchGetQuery(planReadRanges(planTab))}`)) as { valueRanges?: { values?: unknown[][] }[] };
  const grids = (body.valueRanges ?? []).map((v) => (v.values ?? []) as Grid);
  if (grids.length !== 4) return r.refuse(`Expected 4 ranges back, got ${grids.length}.`);
  const [planGrid, ...dayGrids] = grids;
  const days = Object.fromEntries(DIETS.map((d, i) => [d, dayGrids[i]])) as Record<DietKey, Grid>;

  r.line(`coach tab: ${planTab}; hidden day tabs: ${[...hidden].map((d) => DAY_TAB[d]).join(", ") || "none"}`);
  const layout = layoutProblems(planTab, planGrid, days);
  r.counts.layoutDiffers = layout.length;
  r.line(`layout: ${layout.length ? `${layout.length} label(s) differ from the template: ${layout.slice(0, SHOW).join(", ")}` : "matches the template"}`);
  if (layout.length) {
    // The cells below would mean something else.
    r.problems.push(...layout);
    return r.done(false, "The layout differs from the template, so the plan was not read. Nothing was written.");
  }

  const read = planFromSheet(planTab, planGrid, days, hidden);
  r.counts.readProblems = read.problems.length;
  r.line(`read problems: ${read.problems.length}`);
  for (const p of read.problems) r.line(`  ${p}`);
  r.counts.notes = read.notes.length;
  r.line(`notes (what the app would change): ${read.notes.length}`);
  r.warnings.push(...read.notes);

  const checked = validatePlan(read.plan, { knownFoods, knownTsp });
  if (checked.ok) {
    r.counts.validationErrors = 0;
    r.line("validation: the plan is valid for the app (food bank and TSP table)");
  } else {
    const errors = Object.entries(checked.errors);
    r.counts.validationErrors = errors.length;
    r.line(`validation: ${errors.length} error(s)`);
    for (const [path, message] of errors) {
      const m = /^meals\.(\w+)\.(\d+)\.(\w+)\.food$/.exec(path);
      const shown = m ? ` ("${read.plan.meals[m[1] as DietKey][Number(m[2])][m[3] as "carb1"].food}")` : "";
      r.line(`  ${path}: ${message}${shown}`);
    }
  }

  // Compare with the plan as read (not the validated one), so an unknown food shows as the cells it changes.
  const { compared, diffs } = compareWithSheet(read.plan, bank, seasoning, days);
  // The blank Veg rows' unit cells are a change the app is expected to make (`isBlankVegUnit`, with their note above), not a differing cell.
  const blankVegUnits = diffs.filter((d) => isBlankVegUnit(read.plan, d)).length;
  const differ = diffs.filter((d) => !isBlankVegUnit(read.plan, d));
  r.counts.compared = compared;
  r.counts.differ = differ.length;
  r.counts.blankVegUnits = blankVegUnits;
  r.line(`compare: ${compared} computed cells, ${differ.length} differ${blankVegUnits ? ` (besides ${blankVegUnits} blank Veg unit cell(s), which the app fills with "g")` : ""}`);
  const byTab = new Map<string, number>();
  for (const d of differ) byTab.set(d.tab, (byTab.get(d.tab) ?? 0) + 1);
  for (const [tab, n] of byTab) r.line(`  ${tab}: ${n}`);
  for (const d of differ.slice(0, SHOW)) r.line(`  ${d.tab}!${d.cell}: app ${short(d.app)}, sheet ${short(d.sheet)}`);
  if (differ.length > SHOW) r.line(`  ... and ${differ.length - SHOW} more`);

  const existing = await db.select({ id: planVersions.id }).from(planVersions).where(eq(planVersions.clientId, clientId)).limit(1);
  r.problems.push(...saveRefusals(read, checked.ok, diffs, existing.length > 0));
  if (mode === "check") return r.done(r.problems.length === 0, r.problems.length ? `Save would refuse: ${r.problems.join("; ")}. Nothing was written.` : "Save would save this as plan version 1. Nothing was written.");
  if (r.problems.length || !checked.ok) return r.done(false, `Not saved: ${r.problems.join("; ")}. Nothing was written.`);
  let result: { version: number };
  try {
    // The no-plan check above is outside savePlan's transaction, so it checks again inside it (two tabs saving at once).
    result = await savePlan(db, { clientId, plan: checked.plan, reason: "Read from the client's existing sheet", effectiveFromWeek: null, firstOnly: true });
  } catch (e) {
    if (e instanceof PlanExists) return r.refuse("Not saved: another plan was saved meanwhile. Nothing was written.");
    throw e;
  }
  r.counts.version = result.version;
  return r.done(true, `Saved as plan version ${result.version}; the sheet was not written.`);
}

const HISTORY_HEADERS = ["From wk", "High cals", "High days", "Low cals", "Low days", "Refeed cals", "Refeed days", "Steps", "Cardio sessions", "Min / session", "What changed"];

/**
 * Reads the linked sheet's coaching history (each week's phase and notes, the change log, the water targets, the show
 * date) and its dated Daily Tracker rows, and imports them in one transaction (scripts/import-coaching-history.ts):
 * the weekly notes, the change log, plan v1's water and effective week, and the show date. Refused unless the client
 * has only plan v1, with no effective week, and no history or show date yet. One Google GET; the sheet is never written.
 */
export async function importHistory(db: Db, connect: Connect, clientId: string, mode: StepMode): Promise<StepResult> {
  const turn = await outOfTurn(db, clientId, (s) =>
    !s.planRead.done ? "Read the plan first: the history import adds to plan v1." : s.converted.done ? "The sheet is already converted, so there is no Coaching tab to import the history from." : null,
  );
  if (turn) return refused(turn);
  const found = await linkedClient(db, clientId);
  if (!found.ok) return refused(found.message);
  const { client, fileId } = found;
  const r = new Report();
  try {
    // Everything the save refuses that does not depend on the sheet, before Google is asked for anything.
    const { version } = await checkCoachingHistoryImport(db, client.id, fileId);
    const schedule = { timezone: client.timezone, rules: await getSchedule(db, client.id) };
    const api = await connect();
    const ranges = ["'Coaching'!D18:D69", "'Coaching'!T18:T69", "'Coaching'!A76:K95", "'Coaching'!J5:J7", "'Coaching'!R11", "'Coaching'!A74:K74", TRACKER_RANGE];
    let body: { valueRanges?: { range?: string; values?: Grid }[] };
    try {
      body = (await api("GET", `${SHEETS}/${fileId}/values:batchGet?${batchGetQuery(ranges)}`)) as typeof body;
    } catch (e) {
      if (e instanceof GoogleTokenExpired) throw e;
      throw new HistoryImportError("Google history read failed. Check Google sign-in and the Coaching tab; no sheet or DB writes were made.");
    }
    if (body.valueRanges?.length !== ranges.length) throw new HistoryImportError("Google did not return all history ranges.");
    const [phases, notes, log, water, showDate, headers, tracker] = body.valueRanges.map((v) => v.values ?? []);
    if (HISTORY_HEADERS.some((h, i) => headers[0]?.[i] !== h)) throw new HistoryImportError("Coaching!A74:K74: change-log headings differ; import refused.");
    let parsed: ReturnType<typeof parseTrackerRows>;
    try {
      parsed = parseTrackerRows(tracker.map((row) => [...row]));
    } catch {
      throw new HistoryImportError("The Daily Tracker tab is not laid out as the app expects; import refused.");
    }
    if (parsed.ignored) throw new HistoryImportError("Daily Tracker contains unreadable entries; import refused.");
    const history = parseCoachingHistory({ phases, notes, log, water, showDate, days: parsed.days, schedule, readAt: version.createdAt });
    planWithWater(version.data, history.water); // the save's own refusal, named in the check too
    const waterTargets = history.water.filter((n) => n !== null).length;
    Object.assign(r.counts, { weeks: history.weeks.length, logRows: history.log.length, waterTargets, datedBlocks: history.datedBlocks, renumbered: history.renumbered, effectiveFromWeek: history.effectiveFromWeek });
    r.line(`History: ${history.weeks.length} annotated weeks; ${history.log.length} change-log rows; ${waterTargets} water targets; show date ${history.showDate ? "set" : "empty"}.`);
    r.line(`Sheet weeks: ${history.renumbered} of ${history.datedBlocks} land in an app week with a different number (each goes to the app week holding most of its days).`);
    r.line(`Plan v1 applies from app week ${history.effectiveFromWeek}, from its original read date.`);
    r.warnings.push(...historyWarnings(history, version.data));
    if (mode === "check") return r.done(true, "Dry run: nothing was written.");
    await saveCoachingHistory(db, client.id, fileId, history);
    const warned = r.warnings.length ? ` Saved with ${r.warnings.length} warning${r.warnings.length === 1 ? "" : "s"}: plan v1 is what the app uses from its week on.` : "";
    return r.done(true, `Saved in one DB transaction. The sheet was not written.${warned}`);
  } catch (e) {
    // Driver errors may carry bound values; only the import's own refusals are shown here, the rest go to the caller.
    if (e instanceof HistoryImportError) return r.refuse(e.message);
    throw e;
  }
}

/** What converting needs from the database: the latest plan's writes, before any Google sign-in. */
async function conversionSetup(db: Db, clientId: string, now: Date) {
  const found = await linkedClient(db, clientId);
  if (!found.ok) return { ok: false as const, message: found.message };
  const { client, fileId } = found;
  // The latest saved plan, the client's schedule, start date and show date, the food bank and seasoning.
  const detail = await getClientDetail(db, clientId, now);
  if (!detail?.plan || detail.planVersion === null) return { ok: false as const, message: "This client has no saved plan." };
  const setup = { ...detail.schedule, startDate: client.startDate ?? null, showDate: client.showDate ?? null, contact: { name: client.displayName, email: client.email ?? null, phone: client.phone ?? null } };
  const writes = await clientFileWritesFor(db, detail.plan, setup, now);
  return { ok: true as const, fileId, planVersion: detail.planVersion, setup, writes };
}

/**
 * The dry run (scripts/convert-dry-run.ts without a flag): two GETs, nothing written; the blockers are the report's
 * problems. `converted` when the file is an app-made client file already (a conversion whose recording failed after
 * Google applied it, say): then there is no report, and the caller says so instead of listing blockers.
 */
async function conversionReport(api: GoogleApi, prep: Extract<Awaited<ReturnType<typeof conversionSetup>>, { ok: true }>, now: Date): Promise<{ r: Report; converted: boolean; titles: string[] }> {
  const r = new Report();
  const { input } = await readConversionInput(api, prep.fileId, prep.writes);
  const titles = input.tabs.map((t) => t.title);
  if (isConvertedFile(titles)) return { r, converted: true, titles };
  const { blockers, warnings, summary } = conversionFindings(input);
  warnings.push(...setupCellsLeftOut(prep.setup, now));
  const set = (already: boolean, to: string) => (already ? `already ${to}` : `not ${to}, will be set to ${to}`);
  Object.assign(r.counts, {
    planVersion: prep.planVersion,
    tabs: summary.tabs,
    formulas: summary.formulas,
    foodMenuFormulas: summary.foodMenuFormulas,
    foodMenuFormulasReplaced: summary.foodMenuFormulasReplaced,
    coachingReaders: summary.coachingReaders,
    coachingReadersReplaced: summary.coachingReadersReplaced,
    writtenCells: summary.writtenCells,
    formulasOverwritten: summary.formulasOverwritten,
    blockers: blockers.length,
    warnings: warnings.length,
  });
  r.line(`plan version: ${prep.planVersion}; tabs: ${summary.tabs}; file time zone: ${set(summary.timeZoneIsUtc, "Etc/UTC")}; locale: ${set(summary.localeIsEnUs, "en_US")}`);
  r.line(`formulas on the tabs that stay: ${summary.formulas}`);
  r.line(`  reading the Food Menu: ${summary.foodMenuFormulas} (${summary.foodMenuFormulasReplaced} written over by the conversion)`);
  r.line(`  reading Coaching: ${summary.coachingReaders} (${summary.coachingReadersReplaced} written over by the conversion)`);
  r.line(`cells the app writes: ${summary.writtenCells}, of which ${summary.formulasOverwritten} hold a formula now`);
  r.line(`blockers: ${blockers.length}`);
  r.line(`warnings: ${warnings.length}`);
  r.problems.push(...blockers);
  r.warnings.push(...warnings);
  return { r, converted: false, titles };
}

/**
 * Says what converting the linked, hand-built sheet in place would do and what would block it or make Update sheet
 * refuse the file afterwards (scripts/convert-dry-run.ts). Reads only: two GETs, no cell values.
 */
export async function convertCheck(db: Db, connect: Connect, clientId: string, now: Date): Promise<StepResult> {
  // It may run before the history is imported, for information, but then says the conversion must wait for it.
  let historyImported = false;
  const turn = await outOfTurn(db, clientId, (s) => {
    historyImported = s.historyImported.done;
    return s.converted.done ? ALREADY_CONVERTED : null;
  });
  if (turn) return refused(turn);
  const prep = await conversionSetup(db, clientId, now);
  if (!prep.ok) return refused(prep.message);
  const api = await connect();
  const { r, converted, titles } = await conversionReport(api, prep, now);
  if (converted) return r.refuse(ALREADY_CONVERTED);
  if (r.problems.length > 0) return r.done(false, "The sheet cannot be converted while there are blockers. Nothing was written.");
  // As the conversion itself refuses (`prepareConversion`), so a clean check is one the conversion accepts.
  const { lost } = await lostReferencesShowing(api, prep.fileId, titles);
  if (lost.length > 0) {
    r.problems.push(...lost);
    return r.done(false, "The sheet already shows a lost reference, so it cannot be converted. Nothing was written.");
  }
  if (!historyImported) return r.refuse(IMPORT_HISTORY_FIRST);
  return r.done(true, "Nothing blocks the conversion. Nothing was written.");
}

/** The refusal for a trial copy or the conversion out of turn: before the history import, or once converted. */
const convertTurn = (s: BringInState) => (s.converted.done ? ALREADY_CONVERTED : !s.historyImported.done ? IMPORT_HISTORY_FIRST : null);

export type TrialCopyResult = StepResult & {
  /** The copy left in the private folder for the coach to open and then trash, when one is kept. */
  copy: { name: string; url: string; private: boolean } | null;
};

/**
 * The conversion tried on a private copy (scripts/convert-dry-run.ts --copy): the check first, then, with no blockers,
 * `convertSheetCopy` into the private coaching folder (where the prepared template sits). The client's sheet is only
 * read and nothing is recorded or backed up. A copy refused before its write is deleted; one converted is kept, with its
 * link, for the coach to open every tab and then trash.
 */
export async function convertTrialCopy(db: Db, connect: () => Promise<GoogleSettings>, clientId: string, now: Date): Promise<TrialCopyResult> {
  const turn = await outOfTurn(db, clientId, convertTurn);
  if (turn) return { ...refused(turn), copy: null };
  const prep = await conversionSetup(db, clientId, now);
  if (!prep.ok) return { ...refused(prep.message), copy: null };
  const settings = await connect();
  const api = settings.api;
  const { r, converted } = await conversionReport(api, prep, now);
  if (converted) return { ...r.refuse(ALREADY_CONVERTED), copy: null };
  if (r.problems.length > 0) return { ...r.done(false, "Not converting while there are blockers; nothing was written."), copy: null };

  const trial = await convertSheetCopy(db, async () => api, clientId, now, { folderId: await trialCopyFolder(api, settings.preparedId), allowedEmails: settings.allowedEmails });
  if (trial.ok) r.counts.cellsWritten = trial.cellsWritten;
  else {
    r.problems.push(...(trial.problems.length > 0 ? trial.problems.map(printableProblem) : [printableProblem(trial.message)]));
    r.line(`problems: ${trial.problems.length}`);
  }
  const copy = trial.copyId && trial.name ? { name: trial.name, url: `https://docs.google.com/spreadsheets/d/${trial.copyId}/edit`, private: trial.ok || trial.foundPrivate } : null;
  if (copy) r.line(`copy: "${copy.name}" in the private Drive folder, ${copy.private ? "not shared; trash it when you have looked" : "IT MAY BE SHARED: delete it now"}`);
  const outcome = trial.ok
    ? `Copy converted and read back: cells written: ${trial.cellsWritten}.`
    : trial.batchSent
      ? "The copy did not convert cleanly and is kept."
      : trial.kept
        ? "Refused before any write, but the copy could not be deleted."
        : "Refused; no copy is left.";
  return { ...r.done(trial.ok, `${outcome} Nothing was written to the client's sheet or recorded.`), copy };
}

export type ApplyResult = StepResult & { backupId: string | null; sheetChanged: boolean };

const BACKUP_HOLDS = "the Coaching tab's values and formulas, the cells written and the dropdowns removed; not its notes or dropdowns, the Food Menu or formatting: the sheet's Version history is the full restore";

/**
 * Converts the linked sheet in place (scripts/convert-dry-run.ts --apply): the check, then, with no blockers,
 * `convertClientSheet`, which checks again, saves the backup in the database (`dbBackupWriter`), sends one batch, reads
 * the file back and records the plan version. Once it is done, Update sheet writes to the file.
 *
 * `db` must be the database itself, never a transaction handle: the backup row has to commit before the batch is sent,
 * so that a failure after Google applied it cannot roll the backup back (`dbBackupWriter` throws for a transaction).
 */
export async function convertApply(db: Db, connect: Connect, clientId: string, now: Date): Promise<ApplyResult> {
  const saveBackup = dbBackupWriter(db);
  const turn = await outOfTurn(db, clientId, convertTurn);
  if (turn) return { ...refused(turn), backupId: null, sheetChanged: false };
  const prep = await conversionSetup(db, clientId, now);
  if (!prep.ok) return { ...refused(prep.message), backupId: null, sheetChanged: false };
  const api = await connect();
  const { r, converted } = await conversionReport(api, prep, now);
  if (converted) return { ...r.refuse(ALREADY_CONVERTED), backupId: null, sheetChanged: false };
  if (r.problems.length > 0) return { ...r.done(false, "Not converting while there are blockers; nothing was written."), backupId: null, sheetChanged: false };

  const result = await convertClientSheet(db, async () => api, clientId, now, { saveBackup });
  const backupId = result.backupId ?? null;
  if (backupId) r.line(`backup: sheet backup ${backupId} in the database (${BACKUP_HOLDS})`);
  if (result.ok) {
    Object.assign(r.counts, { planVersion: result.planVersion, cellsWritten: result.cellsWritten, coachingCells: result.coachingCells });
    r.line(`converted: plan version ${result.planVersion}; cells written: ${result.cellsWritten}; Coaching cells with content (deleted with the tab, all in the backup): ${result.coachingCells}`);
    return { ...r.done(true, printableProblem(result.message)), backupId, sheetChanged: true };
  }
  // As the script printed it: the problems one by one, or the message when there are none (it may quote a time zone
  // or locale mid-sentence, which `printableProblem` cannot take out of a whole message, so it is never the outcome).
  r.problems.push(...(result.problems.length > 0 ? result.problems.map(printableProblem) : [printableProblem(result.message)]));
  const outcome = result.sheetChanged ? "The conversion was sent but did not finish cleanly; nothing was recorded." : "Refused; nothing was written.";
  const kept = backupId ? ` The backup is sheet backup ${backupId} in the database; the sheet's Version history is the full restore.` : "";
  return { ...r.done(false, `${outcome}${kept}`), backupId, sheetChanged: result.sheetChanged };
}

type Diffs = { differ: string[]; sameText: string[] };
type ClientRow = typeof clients.$inferSelect;
type PartContext = { today: string; contact: ClientContact };

/** What differs between the five hand-typed part reads; everything else they share (`partRunner`). */
type PartSpec<Tab, Read extends { problems: string[] }, D extends Diffs> = {
  /** As the report names the part: "latest plan: version 3, <name> not managed yet". */
  name: string;
  /** The plan field holding the part (and the prefix of its change paths). */
  key: SheetPart;
  /** "the programme", as in "the plan with the programme is valid for the app". */
  what: string;
  /** As in "plan fields outside <outside> that would change". */
  outside: string;
  query: string;
  load: (body: unknown) => Tab;
  layout: (tab: Tab) => string[];
  layoutWord: string;
  read: (tab: Tab, ctx: PartContext) => Read;
  /** The counts and addresses the script printed after the read problems. */
  summary: (read: Read, before: Plan | null) => string[];
  intro?: (client: ClientRow) => string[];
  withPart: (before: Plan, read: Read) => Plan;
  managed: (plan: Plan) => boolean;
  validateToday?: boolean;
  pathCell: (path: string) => string | null;
  diffs: (plan: Plan, read: Read, ctx: PartContext) => D;
  /** Lines printed between validation and the compare (the Dashboard and standard texts count the values replaced). */
  beforeCompare?: (before: Plan, plan: Plan) => string[];
  compared: string;
  /** Lines printed right after the cells that would change. */
  afterDiffer?: (diffs: D) => string[];
  sameText: string;
  afterCompare?: (plan: Plan, tab: Tab) => string[];
  refusals: (input: { read: Read; hasPlan: boolean; alreadyManaged: boolean; valid: boolean; diffs: D; otherChanges: number }) => string[];
};

type PartRunner = (db: Db, connect: Connect, clientId: string, now: Date, mode: StepMode) => Promise<StepResult>;

/** Counts of the values a save would replace in the stored plan, as the Dashboard and standard texts scripts print them. */
const replacedFields = (key: SheetPart, label: string) => (before: Plan, plan: Plan) => {
  // Values typed in the editor while the switch was off are replaced by the sheet's; a count only, never the values.
  const replaced = diffPlans(before, plan).filter((c) => c.fieldPath.startsWith(`${key}.`) && c.fieldPath !== `${key}.managed`);
  const held = replaced.filter((c) => c.oldValue !== null && c.oldValue !== "").length;
  return [`${label} fields the save would change in the stored plan: ${replaced.length}, of which ${held} held a value there (replaced by the sheet's)`];
};

/**
 * The shared body of the part reads (scripts/{training,supplements,day-notes,dashboard,standard-texts}-read-dry-run.ts):
 * one GET of the part's cells; the layout, the read, validation of the latest plan with the part, and a compare of
 * every cell Update sheet would write. Saving needs the layout to match, everything read, a valid plan, the part not
 * managed yet, nothing outside the part changing and no cell changing at the next Update sheet; it saves a new plan
 * version with the part managed by the app, counted from the same week as the one before it.
 */
function partRunner<Tab, Read extends { problems: string[] }, D extends Diffs>(spec: PartSpec<Tab, Read, D>): PartRunner {
  return async (db, connect, clientId, now, mode) => {
    const turn = await outOfTurn(db, clientId, (s) => (s.converted.done ? null : `Convert the sheet first: ${spec.what} is taken over once the sheet is converted.`));
    if (turn) return refused(turn);
    const found = await linkedClient(db, clientId);
    if (!found.ok) return refused(found.message);
    const { client, fileId } = found;
    const r = new Report();
    const ctx: PartContext = {
      // The client's date, as the plan editor checks a date of birth against; it also settles a two-digit year of birth.
      today: localDate(now, client.timezone),
      contact: { name: client.displayName, email: client.email, phone: client.phone },
    };
    for (const line of spec.intro?.(client) ?? []) r.line(line);
    const [latest] = await db.select().from(planVersions).where(eq(planVersions.clientId, clientId)).orderBy(desc(planVersions.version)).limit(1);
    const before = latest ? withDefaults(latest.data) : null;
    r.line(before ? `latest plan: version ${latest.version}, ${spec.name} ${spec.managed(before) ? "already managed by the app" : "not managed yet"}` : "latest plan: none saved");

    const api = await connect();
    let tab: Tab;
    try {
      tab = spec.load(await api("GET", `${SHEETS}/${fileId}?${spec.query}`));
    } catch (e) {
      if (e instanceof GoogleTokenExpired) throw e;
      return r.refuse(`The sheet could not be read (${printableError(e)}). Nothing was written.`);
    }

    const layout = spec.layout(tab);
    r.counts.layoutDiffers = layout.length;
    r.line(`layout: ${layout.length ? `${layout.length} ${spec.layoutWord} differ from the template: ${listed(layout)}` : "matches the template"}`);
    if (layout.length) {
      // The cells below would mean something else.
      r.problems.push(...layout);
      return r.done(false, "The layout differs from the template, so nothing was read. Nothing was written.");
    }

    const read = spec.read(tab, ctx);
    r.counts.readProblems = read.problems.length;
    r.line(`read problems: ${read.problems.length}`);
    for (const p of read.problems.slice(0, SHOW)) r.line(`  ${p}`);
    if (read.problems.length > SHOW) r.line(`  ... and ${read.problems.length - SHOW} more`);
    for (const line of spec.summary(read, before)) r.line(line);
    if (!before) return r.refuse(`Not saved: the client has no saved plan to add ${spec.what} to. Nothing was written.`);

    const { knownFoods, knownTsp } = await knownFoodsAndTsp(db);
    const checked = validatePlan(spec.withPart(before, read), { knownFoods, knownTsp, ...(spec.validateToday ? { today: ctx.today } : {}) });
    if (!checked.ok) {
      const errors = Object.entries(checked.errors);
      r.counts.validationErrors = errors.length;
      r.line(`validation: ${errors.length} error(s)`);
      // An error is shown by its cell; the message is the app's own text, never the cell's.
      for (const [path, message] of errors.slice(0, SHOW)) r.line(`  ${spec.pathCell(path) ?? path}: ${message}`);
      if (errors.length > SHOW) r.line(`  ... and ${errors.length - SHOW} more`);
    } else {
      r.counts.validationErrors = 0;
      r.line(`validation: the plan with ${spec.what} is valid for the app`);
    }

    // With an invalid plan there is nothing the app would write, so every cell counts as compared with nothing.
    const diffs = checked.ok ? spec.diffs(checked.plan, read, ctx) : ({ differ: [], sameText: [], filled: [] } as unknown as D);
    const otherChanges = checked.ok ? diffPlans(before, checked.plan).filter((c) => !c.fieldPath.startsWith(`${spec.key}.`)).length : 0;
    if (checked.ok) {
      Object.assign(r.counts, { differ: diffs.differ.length, sameText: diffs.sameText.length, otherChanges });
      for (const line of spec.beforeCompare?.(before, checked.plan) ?? []) r.line(line);
      r.line(`compare: ${spec.compared}, ${diffs.differ.length} would change at the next Update sheet`);
      if (diffs.differ.length) r.line(`  ${listed(diffs.differ)}`);
      for (const line of spec.afterDiffer?.(diffs) ?? []) r.line(line);
      r.line(`stored another way but reading the same (${spec.sameText}): ${diffs.sameText.length}`);
      if (diffs.sameText.length) r.line(`  ${listed(diffs.sameText)}`);
      for (const line of spec.afterCompare?.(checked.plan, tab) ?? []) r.line(line);
      if (otherChanges) r.line(`plan fields outside ${spec.outside} that would change: ${otherChanges}`);
    }

    r.problems.push(...spec.refusals({ read, hasPlan: true, alreadyManaged: spec.managed(before), valid: checked.ok, diffs, otherChanges }));
    if (mode === "check") return r.done(r.problems.length === 0, r.problems.length ? `Save would refuse: ${r.problems.join("; ")}. Nothing was written.` : "Save would save this as a new plan version. Nothing was written.");
    if (r.problems.length || !checked.ok) return r.done(false, `Not saved: ${r.problems.join("; ")}. Nothing was written.`);
    const result = await savePlan(db, { clientId, plan: checked.plan, reason: "Read from the sheet", effectiveFromWeek: latest.effectiveFromWeek });
    // The checks above are outside savePlan's transaction; a plan saved in between would sit between the two.
    if (result.version !== latest.version + 1) r.warnings.push(`Another plan was saved meanwhile, so this became version ${result.version}; check the plan history.`);
    Object.assign(r.counts, { version: result.version, changed: result.changed });
    return r.done(true, `Saved as plan version ${result.version} with ${result.changed} changed field(s); the sheet was not written.`);
  };
}

const rangesQuery = (ranges: readonly string[], fields: string) => `${ranges.map((range) => `ranges=${encodeURIComponent(range)}`).join("&")}&fields=${encodeURIComponent(fields)}`;
const filledText = (text: string) => (text.trim() === "" ? "empty" : "filled");
const NUMBER_OR_SPACES = "a number as text, or spaces around the text";

const PARTS: Record<SheetPart, PartRunner> = {
  training: partRunner({
    name: "training",
    key: "training",
    what: "the programme",
    outside: "training",
    query: rangesQuery([TRAINING_READ_RANGE], TRAINING_READ_FIELDS),
    load: (body) => trainingTabFromResponse(body as TrainingReadResponse),
    layout: trainingLayoutProblems,
    layoutWord: "label(s)",
    read: (tab) => trainingFromSheet(tab),
    summary: (read, before) => [
      `top fields: programme ${filledText(read.training.program)}, phase ${filledText(read.training.phase)}, span ${filledText(read.training.span)}`,
      ...WEEKDAYS.map((day) => {
        const rotation = before ? `, ${before.rotation[day].training === "train" ? "a training day" : "a rest day"} in the plan` : "";
        return `  ${day}: ${read.counts[day].exercises} exercise(s), session ${read.counts[day].session ? "named" : "not named"}${rotation}`;
      }),
    ],
    withPart: (before, read) => ({ ...before, training: read.training }),
    managed: (plan) => plan.training.managed,
    pathCell: (path) => {
      const cell = trainingPathCell(path);
      return cell ? `${TRAINING_TAB}!${cell}` : null;
    },
    diffs: (plan, read) => trainingCellDiffs(plan, read.sheet),
    compared: "388 programme cells",
    sameText: NUMBER_OR_SPACES,
    afterCompare: (plan, tab) => {
      const hidden = hiddenBlocksToShow(plan, tab);
      return hidden.length ? [`hidden now, shown by the next Update sheet (with the same Logbook blocks): ${TRAINING_TAB} ${hidden.join(", ")}`] : [];
    },
    refusals: trainingSaveRefusals,
  }),
  supplements: partRunner({
    name: "supplements",
    key: "supplements",
    what: "the supplement list",
    outside: "supplements",
    query: rangesQuery([SUPPLEMENTS_READ_RANGE], SUPPLEMENTS_READ_FIELDS),
    load: (body) => supplementsTabFromResponse(body as SupplementsReadResponse),
    layout: supplementsLayoutProblems,
    layoutWord: "label(s)",
    read: (tab) => supplementsFromSheet(tab),
    summary: (read) => {
      // Row numbers on the sheet, not what the rows hold.
      const filledRows = read.supplements.rows.flatMap((row, i) => (Object.values(row).some((text) => text.trim() !== "") ? [supplementCell(i, "name").slice(1)] : []));
      return [`supplements: ${read.count} row(s) with a name; rows filled: ${filledRows.length ? filledRows.join(", ") : "none"}`];
    },
    withPart: (before, read) => ({ ...before, supplements: read.supplements }),
    managed: (plan) => plan.supplements.managed,
    pathCell: (path) => {
      const cell = supplementPathCell(path);
      return cell ? `${SUPPLEMENTS_TAB}!${cell}` : null;
    },
    diffs: (plan, read) => supplementCellDiffs(plan, read.sheet),
    compared: "90 supplement cells",
    sameText: NUMBER_OR_SPACES,
    refusals: supplementsSaveRefusals,
  }),
  dayNotes: partRunner({
    name: "day notes",
    key: "dayNotes",
    what: "the day notes",
    outside: "day notes",
    query: rangesQuery(DAY_NOTES_READ_RANGES, DAY_NOTES_READ_FIELDS),
    load: (body) => dayNotesTabsFromResponse(body as DayNotesReadResponse),
    layout: dayNotesLayoutProblems,
    layoutWord: "label(s)",
    read: (tabs) => dayNotesFromSheet(tabs),
    summary: (read, before) => [
      // Counts and cell addresses, not what the cells hold.
      `food sensitivities: ${read.dayNotes.sensitivities ? "filled" : "empty"}`,
      ...DIETS.map((diet) => {
        const meals = read.dayNotes.meals[diet];
        const filled = Object.entries(read.sheet)
          .filter(([at, value]) => at.startsWith(`${DAY_TAB[diet]}!`) && !at.endsWith(`!${SENSITIVITIES_CELL}`) && value !== "")
          .map(([at]) => at.slice(DAY_TAB[diet].length + 1));
        return `${DAY_TAB[diet]}: ${meals.filter((m) => m.notes !== "").length} meal(s) with notes, ${meals.filter((m) => m.water !== null).length} with water, ${before ? `${before.targets[diet].meals} meal(s) in use; ` : ""}cells filled: ${filled.length ? filled.join(", ") : "none"}`;
      }),
    ],
    withPart: (before, read) => ({ ...before, dayNotes: read.dayNotes }),
    managed: (plan) => plan.dayNotes.managed,
    pathCell: dayNotesPathCell,
    diffs: (plan, read) => dayNotesCellDiffs(plan, read.sheet),
    compared: "51 day notes cells",
    sameText: NUMBER_OR_SPACES,
    refusals: dayNotesSaveRefusals,
  }),
  dashboard: partRunner({
    name: "Dashboard details",
    key: "dashboard",
    what: "the Dashboard details",
    outside: "the Dashboard details",
    query: rangesQuery([DASHBOARD_READ_RANGE], DASHBOARD_READ_FIELDS),
    load: (body) => dashboardTabFromResponse(body as DashboardReadResponse),
    layout: dashboardLayoutProblems,
    layoutWord: "label(s)",
    intro: (client) => [`client record: email ${client.email ? "set" : "empty"}, phone ${client.phone ? "set" : "empty"}`],
    read: (tab, ctx) => dashboardFromSheet(tab, ctx.today),
    summary: (read) => {
      // Counts and cell addresses, not what the cells hold.
      const d = read.dashboard;
      const filled = Object.entries(read.sheet).filter(([, value]) => value !== "").map(([a1]) => a1);
      return [`key dates: ${d.keyDates.filter((k) => k.date !== null).length} with a date, ${d.keyDates.filter((k) => k.event !== "").length} with an event`, `cells filled: ${filled.length ? filled.join(", ") : "none"}`];
    },
    withPart: (before, read) => ({ ...before, dashboard: read.dashboard }),
    managed: (plan) => plan.dashboard.managed,
    validateToday: true,
    pathCell: dashboardPathCell,
    diffs: (plan, read, ctx) => dashboardCellDiffs(plan, ctx.contact, read),
    beforeCompare: replacedFields("dashboard", "Dashboard details"),
    compared: `${DASHBOARD_CELL_ADDRESSES.size} Dashboard details cells`,
    afterDiffer: (diffs) => {
      const contactDiffer = diffs.differ.filter((at) => ["Dashboard!B5", "Dashboard!B6", "Dashboard!B7"].includes(at));
      const lines = contactDiffer.length ? [`  ${contactDiffer.join(", ")} differ from the client record; fix the record (contact form) or the sheet first`] : [];
      if (diffs.filled.length) lines.push(`empty on the sheet, filled from the client record at the next Update sheet: ${diffs.filled.join(", ")}`);
      return lines;
    },
    sameText: "a number as text, spaces around the text, an email's capitals, or a date of birth stored another way",
    refusals: dashboardSaveRefusals,
  }),
  standardTexts: partRunner({
    name: "standard texts",
    key: "standardTexts",
    what: "the standard texts",
    outside: "the standard texts",
    query: rangesQuery(STANDARD_TEXTS_READ_RANGES, STANDARD_TEXTS_READ_FIELDS),
    load: (body) => standardTextsTabsFromResponse(body as StandardTextsReadResponse),
    layout: standardTextsLayoutProblems,
    layoutWord: "heading(s)",
    read: (tabs) => standardTextsFromSheet(tabs),
    summary: (read) => {
      const t = read.standardTexts;
      const filledOf = (texts: string[]) => texts.filter((s) => s !== "").length;
      const filled = Object.entries(read.sheet).filter(([, value]) => value !== "").map(([at]) => at);
      return [
        `expectations: ${filledOf(t.expectations)} of ${t.expectations.length} filled; disclaimer: ${t.disclaimer ? "filled" : "empty"}`,
        `Daily Tracker notes boxes: ${filledOf(Object.values(t.trackerNotes))} of 3 filled`,
        `day tabs: overview ${t.overview ? "filled" : "empty"}, note lines ${filledOf(t.noteLines)} of ${t.noteLines.length} filled`,
        `cells filled: ${filled.length ? listed(filled) : "none"}`,
      ];
    },
    withPart: (before, read) => ({ ...before, standardTexts: read.standardTexts }),
    managed: (plan) => plan.standardTexts.managed,
    pathCell: standardTextsPathCell,
    diffs: (plan, read) => standardTextsCellDiffs(plan, read.sheet),
    beforeCompare: replacedFields("standardTexts", "standard texts"),
    compared: "33 standard texts cells",
    sameText: "spaces or line breaks around the text, or \\r\\n line breaks",
    refusals: standardTextsSaveRefusals,
  }),
};

/**
 * Reads one hand-typed part of the linked sheet (training, supplements, day notes, Dashboard details or standard
 * texts) and, with "save" and nothing refusing, saves it as a new plan version with the part managed by the app. One
 * Google GET; the sheet is never written.
 */
export function readPart(db: Db, connect: Connect, clientId: string, now: Date, part: SheetPart, mode: StepMode): Promise<StepResult> {
  return PARTS[part](db, connect, clientId, now, mode);
}
