/** What the bring-in steps (./steps.ts) share: the report, the client and their sheet, and the turn each step waits for. */
import { eq } from "drizzle-orm";
import { clients } from "../../db/schema";
import type { Db } from "../../db/types";
import { isUuid } from "../../db/uuid";
import { getSeasoningBlocks, listFoods } from "../foodbank/store";
import type { GoogleApi } from "../sheets/google-api-type";
import { type BringInState, bringInState } from "./state";

export type StepMode = "check" | "save";

export type StepResult = {
  /** For a check: nothing found would refuse the save. For a save, the trial copy or the conversion: it was done. */
  ok: boolean;
  /** The outcome in a sentence: what a save would do or did, or why nothing was written. */
  message: string;
  /** The report, line by line, as the script printed it, but for the items listed in `problems` and `warnings`. */
  lines: string[];
  counts: Record<string, number>;
  /** What stops the save (or the conversion's blockers), by cell address where there is one. */
  problems: string[];
  warnings: string[];
};

export type Connect = () => Promise<GoogleApi>;

export const SHEETS = "https://sheets.googleapis.com/v4/spreadsheets";
/** How many cells or lines a report lists before it only counts the rest. */
export const SHOW = 25;
export const listed = (items: readonly string[]) => `${items.slice(0, SHOW).join(", ")}${items.length > SHOW ? `, and ${items.length - SHOW} more` : ""}`;
const GONE = "That client no longer exists.";
const NO_SHEET = "This client has no linked sheet.";

/** A step's report as it is built up, line by line. */
export class Report {
  lines: string[] = [];
  counts: Record<string, number> = {};
  problems: string[] = [];
  warnings: string[] = [];
  line(text: string) {
    this.lines.push(text);
  }
  /** Indented lines, the first `SHOW` of them, then how many more there are. */
  items(texts: readonly string[]) {
    for (const text of texts.slice(0, SHOW)) this.line(`  ${text}`);
    if (texts.length > SHOW) this.line(`  ... and ${texts.length - SHOW} more`);
  }
  done(ok: boolean, message: string): StepResult {
    return { ok, message, lines: this.lines, counts: this.counts, problems: this.problems, warnings: this.warnings };
  }
  /** Not ok, with `message` as the reason and, when there are no others, the one problem. */
  refuse(message: string): StepResult {
    if (this.problems.length === 0) this.problems.push(message);
    return this.done(false, message);
  }
}

export const refused = (message: string): StepResult => new Report().refuse(message);

/** The client and their linked sheet, or the refusal. */
export async function linkedClient(db: Db, clientId: string) {
  if (!isUuid(clientId)) return { ok: false as const, message: GONE };
  const [client] = await db.select().from(clients).where(eq(clients.id, clientId)).limit(1);
  if (!client) return { ok: false as const, message: GONE };
  if (!client.sheetFileId) return { ok: false as const, message: NO_SHEET };
  return { ok: true as const, client, fileId: client.sheetFileId };
}

/**
 * Whether the step may run now, from `bringInState`: null when it may, otherwise the refusal (no such client, no linked
 * sheet, or what `rule` says: the step to do first, or that this one is done).
 */
export async function outOfTurn(db: Db, clientId: string, rule: (state: BringInState) => string | null): Promise<string | null> {
  const state = await bringInState(db, clientId);
  if (!state) return GONE;
  if (!state.sheetLinked.done) return NO_SHEET;
  return rule(state);
}

/** The food bank's names and the TSP table, as the plan editor validates against. */
export async function knownFoodsAndTsp(db: Db) {
  const foods = await listFoods(db);
  const blocks = await getSeasoningBlocks(db);
  return { foods, blocks, knownFoods: new Set(foods.map((f) => f.name.toLowerCase())), knownTsp: new Map(blocks.tspOptions.map((o) => [o.label.toLowerCase(), o.label])) };
}

export const batchGetQuery = (ranges: readonly string[]) => {
  const query = new URLSearchParams({ majorDimension: "ROWS", valueRenderOption: "UNFORMATTED_VALUE", dateTimeRenderOption: "SERIAL_NUMBER" });
  for (const r of ranges) query.append("ranges", r);
  return query;
};
