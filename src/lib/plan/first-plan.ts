import { type Plan, type StandardTextsContent, emptyPlan } from "./types";

/**
 * The plan a client with none starts from. The app writes its training programme, supplement list, day-tab notes and
 * water, Dashboard details and standard texts (copied from the coach's defaults) to the sheet it will make, unless the
 * client already has a linked sheet: that one was built by hand, and those parts are left alone, the standard texts
 * blank, until the coach switches them over or the reader fills them.
 */
export function firstPlan(hasSheet: boolean, defaults: StandardTextsContent): Plan {
  const plan = emptyPlan();
  plan.training.managed = !hasSheet;
  plan.supplements.managed = !hasSheet;
  plan.dayNotes.managed = !hasSheet;
  plan.dashboard.managed = !hasSheet;
  if (!hasSheet) plan.standardTexts = { managed: true, ...structuredClone(defaults) };
  return plan;
}
