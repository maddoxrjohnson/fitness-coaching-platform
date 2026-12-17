/** Read-only sheet history parser and one-time, atomic local import. Never logs cell contents. */
import { and, eq } from "drizzle-orm";
import { auditLog, clients, clientWeeks, importedPlanLog, planVersions } from "../../db/schema";
import type { Db } from "../../db/types";
import { type ClientSchedule, localDate } from "../checkins/schedule";
import { planInForce } from "../plan/in-force";
import { MAX_PHASE, MAX_WEEK_NOTES } from "../clients/client-weeks";
import { DIETS } from "../plan/types";
import { WATER_MAX } from "../plan/validate";
import type { Grid } from "./sheet-plan-read";
import { buildWeeks, type TrackerDay } from "./tracker";

export type HistoryInput = { phases: Grid; notes: Grid; log: Grid; water: Grid; showDate: Grid; days: TrackerDay[]; schedule: ClientSchedule; readAt: Date };
export class HistoryImportError extends Error {}

const blank = (v: unknown) => v === undefined || v === null || v === "";
function text(v: unknown, cell: string): string | null {
  if (blank(v)) return null;
  if (typeof v !== "string" || /^#(REF!|N\/A|NAME\?|VALUE!|DIV\/0!|NUM!|NULL!|ERROR!)$/.test(v)) throw new HistoryImportError(`Coaching!${cell}: expected text, not an error or number.`);
  return v;
}
function number(v: unknown, cell: string, whole = false, max = Number.MAX_SAFE_INTEGER): number | null {
  if (blank(v)) return null;
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > max || (whole && !Number.isInteger(v))) throw new HistoryImportError(`Coaching!${cell}: invalid number.`);
  return v;
}
/**
 * A week's phase or notes as the app's own form would store it (`saveClientWeek`): trimmed, a phase's runs of white
 * space collapsed, empty as null. Over the app's limit is refused, not cut: the coach shortens the cell on the sheet.
 */
function weekText(v: unknown, cell: string, max: number, oneLine: boolean): string | null {
  const raw = text(v, cell)?.trim() ?? "";
  const value = oneLine ? raw.replace(/\s+/g, " ") : raw;
  if (value.length > max) throw new HistoryImportError(`Coaching!${cell}: longer than the app's ${max} characters; shorten it on the sheet.`);
  return value || null;
}

export function parseCoachingHistory(input: HistoryInput) {
  const weeks = buildWeeks(input.days, input.schedule);
  const containing = (date: string) => weeks.find((w) => date >= w.firstDate && date <= w.lastDate)?.week;
  // A sheet block goes to the app week that holds most of its days: when the sheet's blocks start
  // on another weekday than the app's weeks, the week holding a block's first day is the one it overlaps least. A tie,
  // possible only for a block that is not 7 days, goes to the earlier week.
  const shared = new Map<number, Map<number, number>>();
  for (const d of input.days) {
    const week = containing(d.date);
    if (!week) continue;
    const counts = shared.get(d.week) ?? new Map<number, number>();
    shared.set(d.week, counts.set(week, (counts.get(week) ?? 0) + 1));
  }
  const blocks = new Map<number, number>();
  for (const [block, counts] of shared) blocks.set(block, [...counts].reduce((best, c) => (c[1] > best[1] || (c[1] === best[1] && c[0] < best[0]) ? c : best))[0]);
  const renumbered = [...blocks].filter(([block, week]) => block !== week).length;
  const appWeek = (block: number, cell: string) => {
    const week = blocks.get(block);
    if (!week) throw new HistoryImportError(`Coaching!${cell}: sheet week cannot be mapped to an app week.`);
    return week;
  };
  const readDate = localDate(input.readAt, input.schedule.timezone);
  const readWeek = containing(readDate);
  const readBlock = input.days.find((d) => d.date === readDate)?.week;
  if (!readWeek || !readBlock) throw new HistoryImportError("The original plan read date is outside the dated tracker weeks.");
  // Plan v1 starts in the app week of its read date, or in the app week its sheet block maps to when that is later:
  // a change-log row of that block was in force when v1 was read, and v1 must not start before it (v1 wins a tie).
  const effectiveFromWeek = Math.max(readWeek, blocks.get(readBlock)!);
  const notes = [];
  const seen = new Set<number>();
  for (let i = 0; i < 52; i++) {
    const phase = weekText(input.phases[i]?.[0], `D${18 + i}`, MAX_PHASE, true);
    const note = weekText(input.notes[i]?.[0], `T${18 + i}`, MAX_WEEK_NOTES, false);
    if (phase === null && note === null) continue;
    const week = appWeek(i + 1, `D${18 + i}/T${18 + i}`);
    if (seen.has(week)) throw new HistoryImportError("Annotated sheet blocks map to the same app week; resolve before importing.");
    seen.add(week);
    notes.push({ week, phase, notes: note });
  }
  const log = [];
  const later: string[] = [];
  for (let i = 0; i < 20; i++) {
    const row = input.log[i] ?? [];
    if (row.every(blank)) continue;
    const position = i + 76;
    const block = number(row[0], `A${position}`, true, 52);
    if (!block) throw new HistoryImportError(`Coaching!A${position}: missing start week.`);
    const fromWeek = appWeek(block, `A${position}`);
    if (block > readBlock) later.push(`A${position}`);
    log.push({ fromWeek, position,
      highCals: number(row[1], `B${position}`), highDays: number(row[2], `C${position}`, true, 7),
      lowCals: number(row[3], `D${position}`), lowDays: number(row[4], `E${position}`, true, 7),
      refeedCals: number(row[5], `F${position}`), refeedDays: number(row[6], `G${position}`, true, 7),
      steps: number(row[7], `H${position}`), cardioSessions: number(row[8], `I${position}`, true),
      minPerSession: number(row[9], `J${position}`), whatChanged: text(row[10], `K${position}`) });
  }
  // The app's plan v1 was read from the sheet in `readBlock`. A change-log row that starts in a later block means the
  // sheet's plan moved on after that read: imported, the row would override v1 from its week on, and v1 would be stale.
  if (later.length) throw new HistoryImportError(`Coaching!${later.join(", ")}: the change log starts a plan after the week plan v1 was read (app week ${effectiveFromWeek}), so the sheet has moved on since. Import refused.`);
  const water = DIETS.map((_, i) => {
    const w = number(input.water[i]?.[0], `J${i + 5}`);
    if (w !== null && w > WATER_MAX) throw new HistoryImportError(`Coaching!J${i + 5}: above the app's maximum of ${WATER_MAX}; lower it on the sheet.`);
    return w;
  });
  const serial = number(input.showDate[0]?.[0], "R11", true, 2958465);
  if (serial === 0) throw new HistoryImportError("Coaching!R11: invalid date.");
  const showDate = serial === null ? null : new Date(Date.UTC(1899, 11, 30) + serial * 86400000).toISOString().slice(0, 10);
  return { weeks: notes, log, water, showDate, effectiveFromWeek, datedBlocks: blocks.size, renumbered };
}

export type CoachingHistory = ReturnType<typeof parseCoachingHistory>;

/**
 * Where the change-log row in force in v1's week disagrees with plan v1 on the step goal or the cardio (calories are
 * left out: the log holds typed calories and the app computes them). Names the row and the fields, never the values.
 * A difference is not refused, since a hand-kept log can lag behind the plan cells, but v1 wins from its week on, so
 * the coach should know before saving. A field the row leaves blank counts as not set (as `planInForce` reads it), so
 * a log that leaves unchanged fields blank warns for them. Empty when they agree or no row is in force.
 */
export function historyWarnings(history: CoachingHistory, v1Data: unknown): string[] {
  const week = history.effectiveFromWeek;
  const rows = history.log.filter((r) => r.fromWeek <= week);
  const logged = planInForce(week, { versions: [], imported: rows });
  const v1 = planInForce(week, { versions: [{ version: 1, data: v1Data, effectiveFromWeek: week }], imported: [] });
  if (!logged || !v1 || rows.length === 0) return [];
  // The same pick as `planInForce`: the latest start, and among rows starting together the later one given.
  const row = rows.reduce((best, r) => (r.fromWeek >= best.fromWeek ? r : best));
  const near = (a: number | null, b: number | null, slack = 1e-9) => a === b || (a !== null && b !== null && Math.abs(a - b) <= slack);
  // The sheet shows minutes per session to one decimal, so the log's weekly total can be off by 0.05 a session.
  const weeklySlack = 0.05 * (logged.cardioSessions ?? 1) + 1e-9;
  const fields = [
    near(logged.stepGoal, v1.stepGoal) ? null : "steps",
    near(logged.cardioSessions, v1.cardioSessions) ? null : "cardio sessions",
    near(logged.weeklyCardioMin, v1.weeklyCardioMin, weeklySlack) ? null : "weekly cardio minutes",
  ].filter((f) => f !== null);
  return fields.length ? [`Coaching!A${row.position}: the change-log row in force when plan v1 was read differs from plan v1 in ${fields.join(", ")}. Plan v1 wins from app week ${week} on; check the sheet did not change after v1 was read.`] : [];
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * Plan v1's stored data with the sheet's water targets set, and nothing else touched: a blank J cell leaves that day
 * type's water as v1 has it, and with no water on the sheet the data comes back as it is (the same object). A stored
 * plan that lacks a day type's targets gets an object holding only the water; reads fill the rest (`withDefaults`).
 */
export function planWithWater(v1Data: unknown, water: (number | null)[]): unknown {
  if (water.every((w) => w === null)) return v1Data;
  const data = structuredClone(v1Data);
  if (!isObj(data)) throw new HistoryImportError("Plan v1 holds no plan data to put the sheet's water targets in; nothing was imported.");
  const targets = isObj(data.targets) ? data.targets : (data.targets = {} as Record<string, unknown>);
  DIETS.forEach((d, i) => {
    if (water[i] === null) return;
    const t = isObj(targets[d]) ? targets[d] : (targets[d] = {} as Record<string, unknown>);
    t.water = water[i];
  });
  return data;
}

type Reader = Pick<Db, "select">;

/**
 * The refusals that do not depend on the sheet's content, shared by the dry run and the save so a dry run that passes
 * is not refused at save for a reason it could have named. Returns the client and plan v1. `lock` holds both rows for
 * the rest of the transaction.
 */
async function importable(tx: Reader, clientId: string, fileId: string, lock: boolean) {
  const clientRows = tx.select().from(clients).where(eq(clients.id, clientId));
  const [client] = await (lock ? clientRows.for("update") : clientRows);
  if (!client || client.sheetFileId !== fileId) throw new HistoryImportError("The linked sheet changed; nothing was imported.");
  const versionRows = tx.select().from(planVersions).where(eq(planVersions.clientId, clientId));
  const versions = await (lock ? versionRows.for("update") : versionRows);
  if (versions.length !== 1 || versions[0].version !== 1 || versions[0].effectiveFromWeek !== null) throw new HistoryImportError("Import requires only plan v1, with no effective week yet.");
  const already = await tx.select({ id: auditLog.id }).from(auditLog).where(and(eq(auditLog.entityId, clientId), eq(auditLog.action, "coaching.import"))).limit(1);
  const notes = await tx.select({ id: clientWeeks.id }).from(clientWeeks).where(eq(clientWeeks.clientId, clientId)).limit(1);
  const log = await tx.select({ id: importedPlanLog.id }).from(importedPlanLog).where(eq(importedPlanLog.clientId, clientId)).limit(1);
  if (already.length || notes.length || log.length || client.showDate !== null) throw new HistoryImportError("Existing coaching history or show date: nothing was imported.");
  return { client, version: versions[0] };
}

/** What the save would refuse before looking at the sheet, for the dry run: throws the same `HistoryImportError`. Reads only. */
export async function checkCoachingHistoryImport(db: Db, clientId: string, fileId: string) {
  return importable(db, clientId, fileId, false);
}

/** A repeat import is refused, so later coach edits cannot be replaced by an old sheet. */
export async function saveCoachingHistory(db: Db, clientId: string, fileId: string, history: CoachingHistory) {
  return db.transaction(async (tx) => {
    const { version } = await importable(tx, clientId, fileId, true);
    const data = planWithWater(version.data, history.water);
    if (history.weeks.length) await tx.insert(clientWeeks).values(history.weeks.map((w) => ({ clientId, ...w })));
    if (history.log.length) await tx.insert(importedPlanLog).values(history.log.map((r) => ({ clientId, ...r })));
    await tx.update(planVersions).set({ data, effectiveFromWeek: history.effectiveFromWeek }).where(eq(planVersions.id, version.id));
    await tx.update(clients).set({ showDate: history.showDate, updatedAt: new Date() }).where(eq(clients.id, clientId));
    await tx.insert(auditLog).values({ action: "coaching.import", entity: "client", entityId: clientId, meta: { weeks: history.weeks.length, logRows: history.log.length, effectiveFromWeek: history.effectiveFromWeek, waterTargets: history.water.filter((n) => n !== null).length, hasShowDate: history.showDate !== null } });
  });
}
