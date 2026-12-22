import { desc, eq } from "drizzle-orm";
import { type clients, planVersions } from "../../db/schema";
import type { Db } from "../../db/types";
import { localDate } from "../checkins/schedule";
import { diffPlans } from "../plan/diff";
import { savePlan } from "../plan/save";
import { DIETS, type Plan, WEEKDAYS, withDefaults } from "../plan/types";
import { validatePlan } from "../plan/validate";
import { DASHBOARD_CELL_ADDRESSES, type ClientContact } from "../sheets/dashboard-cells";
import { dashboardCellDiffs, dashboardPathCell, dashboardSaveRefusals } from "../sheets/dashboard-read";
import { SENSITIVITIES_CELL } from "../sheets/day-notes-cells";
import { dayNotesCellDiffs, dayNotesPathCell, dayNotesSaveRefusals } from "../sheets/day-notes-read";
import { DAY_TAB } from "../sheets/day-tab-cells";
import { GoogleTokenExpired, printableError } from "../sheets/google-api";
import { PART_READS, type PartRead } from "../sheets/part-reads";
import type { PartSaveInput, SheetCellDiffs, SheetReadResponse } from "../sheets/sheet-read";
import { standardTextsCellDiffs, standardTextsPathCell, standardTextsSaveRefusals } from "../sheets/standard-texts-read";
import { SUPPLEMENTS_TAB, supplementCell } from "../sheets/supplement-cells";
import { supplementCellDiffs, supplementPathCell, supplementsSaveRefusals } from "../sheets/supplements-read";
import { TRAINING_TAB } from "../sheets/training-cells";
import { hiddenBlocksToShow, trainingCellDiffs, trainingPathCell, trainingSaveRefusals } from "../sheets/training-read";
import type { SheetPart } from "./state";
import { type Connect, Report, SHEETS, type StepMode, type StepResult, knownFoodsAndTsp, linkedClient, listed, outOfTurn, refused } from "./step-shared";

type ClientRow = typeof clients.$inferSelect;
type PartContext = { today: string; contact: ClientContact };
/** `filled` (Dashboard details only): cells empty on the sheet that Update sheet fills from the client record. */
type Diffs = SheetCellDiffs & { filled?: string[] };

/** What differs between the five hand-typed parts besides their reads (`PART_READS`); everything else they share (`partRunner`). */
type PartSpec<Tab, Read> = {
  /** "the programme", as in "the plan with the programme is valid for the app". */
  what: string;
  /** As in "plan fields outside <outside> that would change". */
  outside: string;
  layoutWord: string;
  /** The counts and addresses reported after the read problems. */
  summary: (read: Read, before: Plan | null) => string[];
  intro?: (client: ClientRow) => string[];
  validateToday?: boolean;
  pathCell: (path: string) => string | null;
  diffs: (plan: Plan, read: Read, ctx: PartContext) => Diffs;
  /** Lines reported between validation and the compare (the Dashboard and standard texts count the values replaced). */
  beforeCompare?: (before: Plan, plan: Plan) => string[];
  compared: string;
  /** Lines reported right after the cells that would change. */
  afterDiffer?: (diffs: Diffs) => string[];
  sameText: string;
  afterCompare?: (plan: Plan, tab: Tab) => string[];
  refusals: (input: PartSaveInput) => string[];
};

type PartRunner = (db: Db, connect: Connect, clientId: string, now: Date, mode: StepMode) => Promise<StepResult>;

/** Counts of the values a save would replace in the stored plan. */
const replacedFields = (key: SheetPart, label: string) => (before: Plan, plan: Plan) => {
  // Values typed in the editor while the switch was off are replaced by the sheet's; a count only, never the values.
  const replaced = diffPlans(before, plan).filter((c) => c.fieldPath.startsWith(`${key}.`) && c.fieldPath !== `${key}.managed`);
  const held = replaced.filter((c) => c.oldValue !== null && c.oldValue !== "").length;
  return [`${label} fields the save would change in the stored plan: ${replaced.length}, of which ${held} held a value there (replaced by the sheet's)`];
};

/**
 * The shared body of the part reads: one GET of the part's cells; the layout, the read, validation of the latest plan
 * with the part, and a compare of every cell Update sheet would write. Saving needs the layout to match, everything
 * read, a valid plan, the part not managed yet, nothing outside the part changing and no cell changing at the next
 * Update sheet; it saves a new plan version with the part managed by the app, counted from the same week as the one
 * before it. `key` is the plan field that holds the part, and the prefix of its change paths.
 */
function partRunner<K extends SheetPart, Tab, Read extends { problems: string[] } & Pick<Plan, K>>(key: K, part: PartRead<Tab, Read>, spec: PartSpec<Tab, Read>): PartRunner {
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
    r.line(before ? `latest plan: version ${latest.version}, ${part.name} ${before[key].managed ? "already managed by the app" : "not managed yet"}` : "latest plan: none saved");

    const api = await connect();
    let tab: Tab;
    try {
      tab = part.load((await api("GET", `${SHEETS}/${fileId}?${part.query}`)) as SheetReadResponse);
    } catch (e) {
      if (e instanceof GoogleTokenExpired) throw e;
      return r.refuse(`The sheet could not be read (${printableError(e)}). Nothing was written.`);
    }

    const layout = part.layout(tab);
    r.counts.layoutDiffers = layout.length;
    r.line(`layout: ${layout.length ? `${layout.length} ${spec.layoutWord} differ from the template: ${listed(layout)}` : "matches the template"}`);
    if (layout.length) {
      // The cells below would mean something else.
      r.problems.push(...layout);
      return r.done(false, "The layout differs from the template, so nothing was read. Nothing was written.");
    }

    const read = part.read(tab, ctx.today);
    r.counts.readProblems = read.problems.length;
    r.line(`read problems: ${read.problems.length}`);
    r.items(read.problems);
    for (const line of spec.summary(read, before)) r.line(line);
    if (!before) return r.refuse(`Not saved: the client has no saved plan to add ${spec.what} to. Nothing was written.`);

    const { knownFoods, knownTsp } = await knownFoodsAndTsp(db);
    const checked = validatePlan({ ...before, [key]: read[key] }, { knownFoods, knownTsp, ...(spec.validateToday ? { today: ctx.today } : {}) });
    if (!checked.ok) {
      const errors = Object.entries(checked.errors);
      r.counts.validationErrors = errors.length;
      r.line(`validation: ${errors.length} error(s)`);
      // An error is shown by its cell; the message is the app's own text, never the cell's.
      r.items(errors.map(([path, message]) => `${spec.pathCell(path) ?? path}: ${message}`));
    } else {
      r.counts.validationErrors = 0;
      r.line(`validation: the plan with ${spec.what} is valid for the app`);
    }

    // With an invalid plan there is nothing the app would write, so every cell counts as compared with nothing.
    const diffs = checked.ok ? spec.diffs(checked.plan, read, ctx) : { differ: [], sameText: [] };
    const otherChanges = checked.ok ? diffPlans(before, checked.plan).filter((c) => !c.fieldPath.startsWith(`${key}.`)).length : 0;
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

    r.problems.push(...spec.refusals({ read, hasPlan: true, alreadyManaged: before[key].managed, valid: checked.ok, diffs, otherChanges }));
    if (mode === "check") return r.done(r.problems.length === 0, r.problems.length ? `Save would refuse: ${r.problems.join("; ")}. Nothing was written.` : "Save would save this as a new plan version. Nothing was written.");
    if (r.problems.length || !checked.ok) return r.done(false, `Not saved: ${r.problems.join("; ")}. Nothing was written.`);
    const result = await savePlan(db, { clientId, plan: checked.plan, reason: "Read from the sheet", effectiveFromWeek: latest.effectiveFromWeek });
    // The checks above are outside savePlan's transaction; a plan saved in between would sit between the two.
    if (result.version !== latest.version + 1) r.warnings.push(`Another plan was saved meanwhile, so this became version ${result.version}; check the plan history.`);
    Object.assign(r.counts, { version: result.version, changed: result.changed });
    return r.done(true, `Saved as plan version ${result.version} with ${result.changed} changed field(s); the sheet was not written.`);
  };
}

const filledText = (text: string) => (text.trim() === "" ? "empty" : "filled");
const NUMBER_OR_SPACES = "a number as text, or spaces around the text";

const PARTS: Record<SheetPart, PartRunner> = {
  training: partRunner("training", PART_READS.training, {
    what: "the programme",
    outside: "training",
    layoutWord: "label(s)",
    summary: (read, before) => [
      `top fields: programme ${filledText(read.training.program)}, phase ${filledText(read.training.phase)}, span ${filledText(read.training.span)}`,
      ...WEEKDAYS.map((day) => {
        const rotation = before ? `, ${before.rotation[day].training === "train" ? "a training day" : "a rest day"} in the plan` : "";
        return `  ${day}: ${read.counts[day].exercises} exercise(s), session ${read.counts[day].session ? "named" : "not named"}${rotation}`;
      }),
    ],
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
  supplements: partRunner("supplements", PART_READS.supplements, {
    what: "the supplement list",
    outside: "supplements",
    layoutWord: "label(s)",
    summary: (read) => {
      // Row numbers on the sheet, not what the rows hold.
      const filledRows = read.supplements.rows.flatMap((row, i) => (Object.values(row).some((text) => text.trim() !== "") ? [supplementCell(i, "name").slice(1)] : []));
      return [`supplements: ${read.count} row(s) with a name; rows filled: ${filledRows.length ? filledRows.join(", ") : "none"}`];
    },
    pathCell: (path) => {
      const cell = supplementPathCell(path);
      return cell ? `${SUPPLEMENTS_TAB}!${cell}` : null;
    },
    diffs: (plan, read) => supplementCellDiffs(plan, read.sheet),
    compared: "90 supplement cells",
    sameText: NUMBER_OR_SPACES,
    refusals: supplementsSaveRefusals,
  }),
  dayNotes: partRunner("dayNotes", PART_READS.dayNotes, {
    what: "the day notes",
    outside: "day notes",
    layoutWord: "label(s)",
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
    pathCell: dayNotesPathCell,
    diffs: (plan, read) => dayNotesCellDiffs(plan, read.sheet),
    compared: "51 day notes cells",
    sameText: NUMBER_OR_SPACES,
    refusals: dayNotesSaveRefusals,
  }),
  dashboard: partRunner("dashboard", PART_READS.dashboard, {
    what: "the Dashboard details",
    outside: "the Dashboard details",
    layoutWord: "label(s)",
    intro: (client) => [`client record: email ${client.email ? "set" : "empty"}, phone ${client.phone ? "set" : "empty"}`],
    summary: (read) => {
      // Counts and cell addresses, not what the cells hold.
      const d = read.dashboard;
      const filled = Object.entries(read.sheet).filter(([, value]) => value !== "").map(([a1]) => a1);
      return [`key dates: ${d.keyDates.filter((k) => k.date !== null).length} with a date, ${d.keyDates.filter((k) => k.event !== "").length} with an event`, `cells filled: ${filled.length ? filled.join(", ") : "none"}`];
    },
    validateToday: true,
    pathCell: dashboardPathCell,
    diffs: (plan, read, ctx) => dashboardCellDiffs(plan, ctx.contact, read),
    beforeCompare: replacedFields("dashboard", "Dashboard details"),
    compared: `${DASHBOARD_CELL_ADDRESSES.size} Dashboard details cells`,
    afterDiffer: (diffs) => {
      const contactDiffer = diffs.differ.filter((at) => ["Dashboard!B5", "Dashboard!B6", "Dashboard!B7"].includes(at));
      const lines = contactDiffer.length ? [`  ${contactDiffer.join(", ")} differ from the client record; fix the record (contact form) or the sheet first`] : [];
      if (diffs.filled?.length) lines.push(`empty on the sheet, filled from the client record at the next Update sheet: ${diffs.filled.join(", ")}`);
      return lines;
    },
    sameText: "a number as text, spaces around the text, an email's capitals, or a date of birth stored another way",
    refusals: dashboardSaveRefusals,
  }),
  standardTexts: partRunner("standardTexts", PART_READS.standardTexts, {
    what: "the standard texts",
    outside: "the standard texts",
    layoutWord: "heading(s)",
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
