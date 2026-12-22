import type { Db } from "../../db/types";
import { getSchedule } from "../checkins/schedule-store";
import { plural } from "../plural";
import { HistoryImportError, checkCoachingHistoryImport, historyWarnings, parseCoachingHistory, planWithWater, saveCoachingHistory } from "../sheets/coaching-history";
import { GoogleTokenExpired } from "../sheets/google-api";
import type { Grid } from "../sheets/sheet-plan-read";
import { TRACKER_RANGE, parseTrackerRows } from "../sheets/tracker";
import { type Connect, Report, SHEETS, type StepMode, type StepResult, batchGetQuery, linkedClient, outOfTurn, refused } from "./step-shared";

const HISTORY_HEADERS = ["From wk", "High cals", "High days", "Low cals", "Low days", "Refeed cals", "Refeed days", "Steps", "Cardio sessions", "Min / session", "What changed"];

/**
 * Reads the linked sheet's coaching history (each week's phase and notes, the change log, the water targets, the show
 * date) and its dated Daily Tracker rows, and imports them in one transaction: the weekly notes, the change log, plan
 * v1's water and effective week, and the show date. Refused unless the client has only plan v1, with no effective week,
 * and no history or show date yet. One Google GET; the sheet is never written.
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
    const warned = r.warnings.length ? ` Saved with ${plural(r.warnings.length, "warning")}: plan v1 is what the app uses from its week on.` : "";
    return r.done(true, `Saved in one DB transaction. The sheet was not written.${warned}`);
  } catch (e) {
    // Driver errors may carry bound values; only the import's own refusals are shown here, the rest go to the caller.
    if (e instanceof HistoryImportError) return r.refuse(e.message);
    throw e;
  }
}
