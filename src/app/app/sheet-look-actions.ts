"use server";

import { getDb } from "@/db/client";
import { requireCoach } from "@/lib/auth";
import { getNow, isDemo } from "@/lib/demo";
import { safeAction } from "@/lib/log/safe-action";
import { sheetLookDeadline } from "@/lib/sheet-look/limits";
import { type SheetLookOutcome, isRowKey, lookCheck, lookRestyle, lookTrialCopy, sheetLookTarget } from "@/lib/sheet-look/steps";
import { GoogleTokenExpired, loadGoogleApi, loadGoogleSettings, printableError } from "@/lib/sheets/google-api";
import { logoUrlLive } from "@/lib/sheets/restyle";

// A server action is a public endpoint: it re-checks access and re-validates its own input, and looks the file up from
// the row's key, never from the form. It is wrapped (src/lib/log/safe-action.ts) so an unhandled failure logs only its
// error name and code. The page that calls it (src/app/app/settings/sheet-look/page.tsx) sets its time limit
// (maxDuration); every Google call but the trial copy's is cut off a minute before it (`sheetLookDeadline`).

export type SheetLookMode = "check" | "copy" | "restyle";
const MODES: readonly SheetLookMode[] = ["check", "copy", "restyle"];

/**
 * One press of a Plan sheet look button. `done` carries the outcome, ok or not; `error` is a refusal before it ran (the
 * demo, an unreadable form, a row with no file) or a failure it threw (an expired Google connection, anything else).
 */
export type SheetLookFormState = { status: "idle" | "done" | "error"; mode?: SheetLookMode; message?: string; outcome?: SheetLookOutcome };

const UNREADABLE: SheetLookFormState = { status: "error", message: "The form could not be read. Reload the page and try again." };

/** Check, Try on a copy, or Restyle, on the file of one row (`row`: "template", "prepared", "test" or "client:<id>"). */
export const sheetLookAction = safeAction("sheetLookAction", async (_prev: SheetLookFormState, formData: FormData): Promise<SheetLookFormState> => {
  await requireCoach();
  // The demo has no Google account behind it.
  if (isDemo()) return { status: "error", message: "Sheets cannot be restyled in the demo." };
  const mode = String(formData.get("mode") ?? "") as SheetLookMode;
  const row = String(formData.get("row") ?? "");
  if (!MODES.includes(mode) || !isRowKey(row)) return UNREADABLE;
  const db = await getDb();
  const target = await sheetLookTarget(db, row);
  if (!target.ok) return { status: "error", mode, message: target.message };
  const until = sheetLookDeadline();
  const connect = () => loadGoogleApi({ db }, { until });
  let outcome: SheetLookOutcome;
  try {
    // A slow site must not hold the press up: no answer in 10 s counts as not live.
    const logoLive = await logoUrlLive((url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(10_000) }));
    outcome =
      mode === "check"
        ? await lookCheck(connect, target, logoLive)
        : mode === "restyle"
          ? await lookRestyle(connect, target, logoLive)
          : await lookTrialCopy(() => loadGoogleSettings({ db }), connect, target, logoLive, getNow());
  } catch (e) {
    return { status: "error", mode, message: e instanceof GoogleTokenExpired ? e.message : `The step could not finish: ${printableError(e)}` };
  }
  return { status: "done", mode, message: outcome.message, outcome };
});
