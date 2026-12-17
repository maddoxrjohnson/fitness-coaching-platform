"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/db/client";
import type { Db } from "@/db/types";
import { requireCoach } from "@/lib/auth";
import type { SheetPart } from "@/lib/bring-in/state";
import { type StepMode, type StepResult, type TrialCopyResult, convertApply, convertCheck, convertTrialCopy, importHistory, readPart, readPlan } from "@/lib/bring-in/steps";
import { isUuid } from "@/lib/checkins/checkin-view";
import { bringInDeadline } from "@/lib/bring-in/limits";
import { getNow, isDemo } from "@/lib/demo";
import { safeAction } from "@/lib/log/safe-action";
import { GoogleTokenExpired, loadGoogleApi, loadGoogleSettings, printableError } from "@/lib/sheets/google-api";

// Server actions are public endpoints: each one re-checks access and re-validates its own input.
// Each is wrapped (src/lib/log/safe-action.ts) so an unhandled failure logs only its error name and code, never a query's
// parameters.
// The page that calls these (src/app/app/clients/[id]/bring-in/page.tsx) sets their time limit (maxDuration); every
// Google call but the trial copy's is cut off a minute before it (`bringInDeadline`). The trial copy's sign-in takes no
// limit: aborting a files.copy on our side would not stop it at Google, and could leave a copy with no id to delete.

export type BringInMode = StepMode | "copy";

/**
 * One press of a Bring in sheet button. `done` carries the step's own result, ok or not; `error` is a refusal before the
 * step ran (the demo, an unreadable form) or a failure it threw (an expired Google connection, anything unexpected).
 */
export type BringInFormState = {
  status: "idle" | "done" | "error";
  /** What was pressed: a Check, the write it allows (Save or Apply), or the trial copy. */
  mode?: BringInMode;
  message?: string;
  result?: StepResult;
  /** The trial copy left for the coach to open and trash. */
  copy?: TrialCopyResult["copy"];
};

const PARTS: readonly SheetPart[] = ["training", "supplements", "dayNotes", "dashboard", "standardTexts"];
const UNREADABLE: BringInFormState = { status: "error", message: "The form could not be read. Reload the page and try again." };

/** After a write: the page itself, the client page (its Bring in sheet link) and the pages showing the plan or the sheet. */
function revalidateBringIn(clientId: string) {
  revalidatePath("/app");
  revalidatePath(`/app/clients/${clientId}/bring-in`);
  revalidatePath(`/app/clients/${clientId}/plan`);
  revalidatePath(`/app/clients/${clientId}/checkins/settings`);
}

/**
 * The shared body: the coach guard, the demo refusal, the client id and form checks, then the step on the database
 * with the server's Google connection. An expired connection says so; any other failure shows `printableError`, which
 * never quotes a failed query. A Save or Apply revalidates the pages, even when refused, so they show the state as it is.
 */
async function runStep<M extends BringInMode>(
  formData: FormData,
  modes: readonly M[],
  step: (db: Db, clientId: string, mode: M) => Promise<StepResult | TrialCopyResult>,
  formReadable: (form: FormData) => boolean = () => true,
): Promise<BringInFormState> {
  await requireCoach();
  // The demo has no Google account behind it, and its database is shared.
  if (isDemo()) return { status: "error", message: "Sheets cannot be brought in in the demo." };
  const clientId = String(formData.get("clientId") ?? "");
  if (!isUuid(clientId)) return { status: "error", message: "That client no longer exists." };
  const mode = String(formData.get("mode") ?? "") as M;
  if (!modes.includes(mode) || !formReadable(formData)) return UNREADABLE;
  const db = await getDb();
  let outcome: StepResult | TrialCopyResult;
  try {
    outcome = await step(db, clientId, mode);
  } catch (e) {
    return { status: "error", mode, message: e instanceof GoogleTokenExpired ? e.message : `The step could not finish: ${printableError(e)}` };
  }
  if (mode === "save") revalidateBringIn(clientId);
  const { ok, message, lines, counts, problems, warnings } = outcome;
  const result: StepResult = { ok, message, lines, counts, problems, warnings };
  return { status: "done", mode, message, result, ...("copy" in outcome ? { copy: outcome.copy } : {}) };
}

/** The server's Google sign-in for one press, its calls ended before the page's time limit. */
const connectApi = (db: Db) => {
  const until = bringInDeadline();
  return () => loadGoogleApi({ db }, { until });
};
const isPart = (form: FormData) => (PARTS as readonly string[]).includes(String(form.get("part") ?? ""));

/** Read the plan: Check, or Save as plan v1. */
export const readPlanAction = safeAction("readPlanAction", async (_prev: BringInFormState, formData: FormData): Promise<BringInFormState> =>
  runStep(formData, ["check", "save"], (db, clientId, mode) => readPlan(db, connectApi(db), clientId, mode)),
);

/** Import the coaching history: Check, or Save. */
export const importHistoryAction = safeAction("importHistoryAction", async (_prev: BringInFormState, formData: FormData): Promise<BringInFormState> =>
  runStep(formData, ["check", "save"], (db, clientId, mode) => importHistory(db, connectApi(db), clientId, mode)),
);

/** Convert the sheet: Check, or Apply ("save"), which converts the client's own sheet in place and keeps the backup. */
export const convertSheetAction = safeAction("convertSheetAction", async (_prev: BringInFormState, formData: FormData): Promise<BringInFormState> =>
  runStep(formData, ["check", "save"], (db, clientId, mode) =>
    mode === "check" ? convertCheck(db, connectApi(db), clientId, getNow()) : convertApply(db, connectApi(db), clientId, getNow()),
  ),
);

/** Make a trial copy: the conversion on a private copy, kept for the coach to open and trash. Records nothing. */
export const trialCopyAction = safeAction("trialCopyAction", async (_prev: BringInFormState, formData: FormData): Promise<BringInFormState> =>
  runStep(formData, ["copy"], (db, clientId) => convertTrialCopy(db, () => loadGoogleSettings({ db }), clientId, getNow())),
);

/** One hand-typed part (training, supplements, day notes, Dashboard details or standard texts): Check, or Save. */
export const readPartAction = safeAction("readPartAction", async (_prev: BringInFormState, formData: FormData): Promise<BringInFormState> =>
  runStep(formData, ["check", "save"], (db, clientId, mode) => readPart(db, connectApi(db), clientId, getNow(), String(formData.get("part")) as SheetPart, mode), isPart),
);
