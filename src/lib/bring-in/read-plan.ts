import { eq } from "drizzle-orm";
import { planVersions } from "../../db/schema";
import type { Db } from "../../db/types";
import { assertSeasoningBlocks, seasoningSetOf } from "../foodbank/seasoning";
import { buildFoodBank } from "../nutrition/calc";
import { PlanExists, savePlan } from "../plan/save";
import { DIETS, type DietKey } from "../plan/types";
import { validatePlan } from "../plan/validate";
import { DAY_TAB } from "../sheets/day-tab-cells";
import { printableError } from "../sheets/google-api";
import { type Grid, compareWithSheet, isBlankVegUnit, layoutProblems, planFromSheet, planReadRanges, saveRefusals } from "../sheets/sheet-plan-read";
import { type Connect, Report, SHEETS, SHOW, type StepMode, type StepResult, batchGetQuery, knownFoodsAndTsp, linkedClient, outOfTurn, refused } from "./step-shared";

/** Sheet values are shown short, so typed text never runs on. */
const short = (v: unknown) => {
  const t = JSON.stringify(v) ?? String(v);
  return t.length > 24 ? `${t.slice(0, 21)}...` : t;
};

/**
 * Reads the plan tabs of the linked sheet (the coach tab, Coaching or Plan, and the three day tabs), rebuilds the plan
 * the app would hold, validates it against the food bank and compares every cell the app would compute with the sheet's
 * own. Saving needs the layout to match, nothing failing to read, a valid plan, no computed number differing (but for
 * the unit of a fully blank Veg row) and no saved plan yet; it saves plan v1. The sheet is never written. Two Google
 * GETs.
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
  r.items(differ.map((d) => `${d.tab}!${d.cell}: app ${short(d.app)}, sheet ${short(d.sheet)}`));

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
