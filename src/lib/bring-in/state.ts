import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { auditLog, clients, planVersions } from "../../db/schema";
import type { Db } from "../../db/types";
import { isUuid } from "../checkins/checkin-view";
import { type Plan, withDefaults } from "../plan/types";

/**
 * A hand-typed part of the sheet that Bring in sheet reads into the plan. Defined here, not with the steps that read
 * the parts (./steps.ts), because the steps build on this state and the state needs the names.
 */
export type SheetPart = "training" | "supplements" | "dayNotes" | "dashboard" | "standardTexts";

/** One step of bringing a client's sheet in: whether it is done and, where the app knows it, when. */
export type StepState = { done: boolean; at: Date | null };

export type BringInState = {
  /** The sheet is linked to the client (`sheet.link` gives the date; a sheet set some other way has none). */
  sheetLinked: StepState;
  /** Plan v1 exists, as the plan read saves it. */
  planRead: StepState;
  /** The coaching history was imported (its `coaching.import` audit row). */
  historyImported: StepState;
  /**
   * The sheet was converted in place: a `sheet.convert` audit row later than the latest `sheet.link` (an older one was
   * for a sheet linked before; it dates the step), or a plan version recorded as
   * written to the sheet, as Update sheet records it after a conversion whose own recording failed once Google had
   * applied it (then undated). `sheetPlanVersion` is the version the sheet was last written with.
   */
  converted: StepState & { sheetPlanVersion: number | null };
  /** Each hand-typed part the latest plan has the app manage, dated by the first version of the run that manages it. */
  parts: Record<SheetPart, StepState>;
};

const PARTS: readonly SheetPart[] = ["training", "supplements", "dayNotes", "dashboard", "standardTexts"];
const NOT_DONE: StepState = { done: false, at: null };

/**
 * When the sheet linked now was converted, by the latest `sheet.link` and `sheet.convert` audit rows: a conversion
 * counts only after the latest link, since relinking (which also clears sheetPlanVersion) starts over. Null for none.
 */
const convertedSince = (linkedAt: Date | null, convertedAt: Date | null) => (convertedAt && (!linkedAt || convertedAt > linkedAt) ? convertedAt : null);

/** The client's audit rows of these actions, newest first. */
const sheetAudits = (db: Db, clientId: string, actions: string[]) =>
  db
    .select({ action: auditLog.action, at: auditLog.at })
    .from(auditLog)
    .where(and(eq(auditLog.entity, "client"), eq(auditLog.entityId, clientId), inArray(auditLog.action, actions)))
    .orderBy(desc(auditLog.at));

/**
 * Whether the client's sheet counts as converted, by `bringInState`'s rule, without reading the plan versions: for the
 * client pages' Bring in sheet link. False for no such client.
 */
export async function isSheetConverted(db: Db, clientId: string): Promise<boolean> {
  if (!isUuid(clientId)) return false;
  const [client] = await db.select({ sheetPlanVersion: clients.sheetPlanVersion }).from(clients).where(eq(clients.id, clientId)).limit(1);
  if (!client) return false;
  if (client.sheetPlanVersion !== null) return true;
  const audits = await sheetAudits(db, clientId, ["sheet.link", "sheet.convert"]);
  const latest = (action: string): Date | null => audits.find((a) => a.action === action)?.at ?? null;
  return convertedSince(latest("sheet.link"), latest("sheet.convert")) !== null;
}

/** Which bring-in steps are done for the client, from the database alone, so a reload shows the same. Null for no such client. */
export async function bringInState(db: Db, clientId: string): Promise<BringInState | null> {
  if (!isUuid(clientId)) return null;
  const [client] = await db.select({ sheetFileId: clients.sheetFileId, sheetPlanVersion: clients.sheetPlanVersion }).from(clients).where(eq(clients.id, clientId)).limit(1);
  if (!client) return null;

  // The latest row of each action; a sheet relinked or converted again counts from its latest.
  const audits = await sheetAudits(db, clientId, ["sheet.link", "coaching.import", "sheet.convert"]);
  const latest = (action: string): Date | null => audits.find((a) => a.action === action)?.at ?? null;

  const versions = await db.select({ version: planVersions.version, data: planVersions.data, createdAt: planVersions.createdAt }).from(planVersions).where(eq(planVersions.clientId, clientId)).orderBy(asc(planVersions.version));
  const v1 = versions.find((v) => v.version === 1);
  const plans = versions.map((v) => ({ plan: withDefaults(v.data), at: v.createdAt }));
  const managedSince = (part: SheetPart): StepState => {
    const managed = (p: Plan) => p[part].managed;
    if (plans.length === 0 || !managed(plans[plans.length - 1].plan)) return NOT_DONE;
    let i = plans.length - 1;
    while (i > 0 && managed(plans[i - 1].plan)) i--;
    return { done: true, at: plans[i].at };
  };

  const linkedAt = latest("sheet.link");
  const converted = convertedSince(linkedAt, latest("sheet.convert"));
  const historyAt = latest("coaching.import");
  return {
    sheetLinked: { done: client.sheetFileId !== null, at: client.sheetFileId !== null ? latest("sheet.link") : null },
    planRead: v1 ? { done: true, at: v1.createdAt } : NOT_DONE,
    historyImported: historyAt ? { done: true, at: historyAt } : NOT_DONE,
    converted: { done: converted !== null || client.sheetPlanVersion !== null, at: converted, sheetPlanVersion: client.sheetPlanVersion },
    parts: Object.fromEntries(PARTS.map((part) => [part, managedSince(part)])) as Record<SheetPart, StepState>,
  };
}

export const FINISH_BRING_IN_FIRST = "Finish Bring in sheet first: import the coaching history before changing the plan.";

/**
 * Why a new plan version must not be saved for the client now, or null when it may. Between the plan read (plan v1
 * from the client's linked, not yet converted sheet) and the history import, which takes plan v1 as the only version
 * and refuses for good once there is another, a plan saved from anywhere in the app (the plan editor, say) would
 * leave the bring-in stuck. The bring-in steps themselves do not ask this. Each app action that saves a plan version
 * for a client calls it first.
 */
export async function planSaveBlocked(db: Db, clientId: string): Promise<string | null> {
  const state = await bringInState(db, clientId);
  if (!state) return null;
  return state.sheetLinked.done && !state.converted.done && state.planRead.done && !state.historyImported.done ? FINISH_BRING_IN_FIRST : null;
}
