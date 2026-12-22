import { eq } from "drizzle-orm";
import type { Db } from "../../db/types";
import { clients } from "../../db/schema";
import { getClientDetail } from "../dashboard/queries";
import { seasoningSetOf } from "../foodbank/seasoning";
import { getSeasoningBlocks, listFoods } from "../foodbank/store";
import { buildFoodBank } from "../nutrition/calc";
import type { Plan } from "../plan/types";
import { type ClientFileWrites, planToClientFile } from "./client-file";
import type { FormulaClient } from "./client-formulas";
import { type ClientSetup, clientSetupCells } from "./setup-cells";

/** What the database holds for a client's sheet: the client with their latest saved plan, the linked file, and the setup the app writes. Null when there is no such client. */
export async function clientForSheet(db: Db, clientId: string, now: Date) {
  const detail = await getClientDetail(db, clientId, now);
  if (!detail) return null;
  const [row] = await db.select({ sheetFileId: clients.sheetFileId, startDate: clients.startDate, showDate: clients.showDate, displayName: clients.displayName, email: clients.email, phone: clients.phone }).from(clients).where(eq(clients.id, clientId)).limit(1);
  const setup: FormulaClient = {
    ...detail.schedule,
    startDate: row?.startDate ?? null,
    showDate: row?.showDate ?? null,
    contact: { name: row?.displayName ?? "", email: row?.email ?? null, phone: row?.phone ?? null },
  };
  return { detail, fileId: row?.sheetFileId ?? null, setup };
}

/**
 * The cells the app writes to a client file for this plan and client setup, at `now` (the time-zone shift is worked
 * out for that instant). Making a draft, updating a sheet and converting one all use this, so they write the same cells.
 */
export async function clientFileWritesFor(db: Db, plan: Plan, client: FormulaClient, now: Date): Promise<ClientFileWrites> {
  const bank = buildFoodBank(await listFoods(db));
  const seasoning = seasoningSetOf(await getSeasoningBlocks(db));
  return planToClientFile(plan, bank, seasoning, client, now);
}

/**
 * Setup the client record does not have at `now`, so the sheet shows its own blank or "not set" for it; said so the
 * coach knows what to set in the app (empty when nothing is missing).
 */
export function setupCellsLeftOut(setup: ClientSetup, now: Date): string[] {
  const cells = clientSetupCells(setup, now);
  const notes: string[] = [];
  if (!("O10" in cells)) notes.push("the check-in day is blank on the sheet: no check-in schedule is set");
  if (!("O11" in cells)) notes.push("the start date is blank on the sheet: no start date is set");
  return notes;
}
