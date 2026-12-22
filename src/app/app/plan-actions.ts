"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/db/client";
import { requireCoach } from "@/lib/auth";
import { planSaveBlocked } from "@/lib/bring-in/state";
import { knownFoodsAndTsp } from "@/lib/bring-in/step-shared";
import { localDate } from "@/lib/checkins/schedule";
import { getClientDetail } from "@/lib/dashboard/queries";
import { getNow, isDemo } from "@/lib/demo";
import { safeAction } from "@/lib/log/safe-action";
import { formToObject } from "@/lib/plan/form";
import { NOTHING_TO_SAVE, PLAN_FORM_OLD, PLAN_MOVED, type PlanFormState } from "@/lib/plan/form-state";
import { PlanMoved, savePlan } from "@/lib/plan/save";
import { validatePlan } from "@/lib/plan/validate";
import { plural } from "@/lib/plural";
import { planStartWeek } from "@/lib/sheets/tracker";

// A server action is a public endpoint: it re-checks access and re-validates its own input. It is wrapped
// (src/lib/log/safe-action.ts) so an unhandled failure logs only its error name and code, never a query's parameters.

/**
 * Saves the plan editor's form as the client's next plan version, with the reason typed. Nothing is saved when the saved
 * plan is another one than the form started from (a second tab, or a page gone back to): the coach is told, and the page
 * comes back with the saved one, so the next press saves over it knowingly.
 */
export const savePlanAction = safeAction("savePlanAction", async (_prev: PlanFormState, formData: FormData): Promise<PlanFormState> => {
  await requireCoach();
  // The demo is shared, so visitors must not change the plans the next one reads.
  if (isDemo()) return { status: "error", message: "Plans cannot be changed in the shared demo." };
  const clientId = String(formData.get("clientId") ?? "");
  const base = String(formData.get("base") ?? "");
  if (base === "") return { status: "error", message: PLAN_FORM_OLD };
  const db = await getDb();
  const { knownFoods, knownTsp } = await knownFoodsAndTsp(db);
  const detail = await getClientDetail(db, clientId);
  if (!detail) return { status: "error", message: "That client no longer exists." };
  // A client mid-way through Bring in sheet keeps plan v1 alone until the coaching history is imported.
  const blocked = await planSaveBlocked(db, clientId);
  if (blocked) return { status: "error", message: blocked };
  // Today in the client's time zone, as the check-in schedule counts days, so a date of birth after it is refused.
  const checked = validatePlan(formToObject(formData.entries()), { knownFoods, knownTsp, today: localDate(getNow(), detail.timezone) });
  if (!checked.ok) return { status: "error", message: "Fix the highlighted fields.", errors: checked.errors };

  const result = await savePlan(db, {
    clientId,
    base,
    plan: checked.plan,
    reason: String(formData.get("reason") ?? ""),
    // On the app's week scale: the week after the one the latest check-in reviews, whatever day this is saved.
    effectiveFromWeek: planStartWeek(detail.tracker.weeks, detail.latest, detail.schedule),
  }).catch((e) => {
    if (e instanceof PlanMoved) return null;
    throw e;
  });
  if (!result) {
    revalidatePath(`/app/clients/${clientId}/plan`);
    return { status: "error", message: PLAN_MOVED };
  }
  revalidatePath("/app");
  revalidatePath(`/app/clients/${clientId}/plan`);
  return {
    status: "saved",
    message: result.first
      ? `Saved as version ${result.version}.`
      : result.changed === 0
        ? NOTHING_TO_SAVE
        : `Saved as version ${result.version}. ${plural(result.changed, "change")} recorded.`,
  };
});
