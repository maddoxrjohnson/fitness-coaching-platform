import { columnLetters, gridRange } from "./a1";
import { CLIENT_TABS } from "./client-file";
import type { GoogleApi } from "./google-api-type";
import type { SheetsRequest } from "./sheet-write";

const DRIVE = "https://www.googleapis.com/drive/v3/files";

/** One of the nine client tabs. */
export type ClientTab = (typeof CLIENT_TABS)[number];

/**
 * The cells a client may edit, by tab, as A1 ranges: everything else on a client tab is locked to the coaching
 * account. The Daily Tracker's shaded input columns (bodyweight and steps in C:D, cardio in H) stop at row 420, so
 * week 52's Weekly Average row (421) stays locked. The Logbook's are the shaded entry cells only: 9 exercise rows of
 * each day block in the week columns G:NG, so the "Set 1 / lbs / reps" labels, the "WEEK n" header formulas and
 * NH1:NH7 stay locked. Every other tab is the app's or the coach's alone.
 */
export const CLIENT_PROTECTION: Record<ClientTab, readonly string[]> = {
  Dashboard: [],
  "Daily Tracker": ["C6:D420", "H6:H420"],
  "High Day": [],
  "Low Day": [],
  "Training Plan": [],
  Logbook: ["G7:NG15", "G20:NG28", "G33:NG41", "G46:NG54", "G59:NG67", "G72:NG80", "G85:NG93"],
  Supplements: [],
  "Refeed Day": [],
  "Food Swaps": [],
};

/** What the rule the app sets says about itself, so a coach looking at Data > Protect sheets and ranges knows where it came from. */
export const CLIENT_PROTECTION_DESCRIPTION = "Client tab: only the shaded cells are editable (set by the app)";

/** A Sheets API GridRange as Google returns it: an index of 0, and a sheet id of 0, are left out. */
export type GridRange = { sheetId?: number; startRowIndex?: number; endRowIndex?: number; startColumnIndex?: number; endColumnIndex?: number };

/** One protection rule as the metadata read returns it (see the field mask in `sheet-check.ts`). */
export type ProtectedRange = {
  protectedRangeId?: number;
  range?: GridRange;
  namedRangeId?: string;
  warningOnly?: boolean;
  editors?: { users?: string[]; groups?: string[]; domainUsersCanEdit?: boolean };
  unprotectedRanges?: GridRange[];
  description?: string;
};

/** A tab of a file with its protection rules. */
export type TabProtection = { sheetId: number; title: string; rules: ProtectedRange[] };

const isClientTab = (title: string): title is ClientTab => (CLIENT_TABS as readonly string[]).includes(title);

/** A GridRange as A1 ("C6:D420"), or "whole tab", "rows 6:420" or "C:D" when it is open-ended. Never names the tab. */
export function gridRangeA1(r: GridRange): string {
  const hasRows = r.startRowIndex !== undefined || r.endRowIndex !== undefined;
  const hasColumns = r.startColumnIndex !== undefined || r.endColumnIndex !== undefined;
  if (!hasRows && !hasColumns) return "whole tab";
  if (!hasColumns) return `rows ${(r.startRowIndex ?? 0) + 1}:${r.endRowIndex ?? ""}`;
  // Google leaves out a start of 0, so a range with any row bound starts at row 1 when it gives none.
  const from = `${columnLetters((r.startColumnIndex ?? 0) + 1)}${hasRows ? (r.startRowIndex ?? 0) + 1 : ""}`;
  const to = `${r.endColumnIndex !== undefined ? columnLetters(r.endColumnIndex) : ""}${r.endRowIndex ?? ""}`;
  return `${from}:${to}`;
}

/** A GridRange as one comparable key: Google leaves out a 0 (sheet id or index), and an end left out means open. */
export const rangeKey = (r: GridRange) => [r.sheetId ?? 0, r.startRowIndex ?? 0, r.endRowIndex ?? "", r.startColumnIndex ?? 0, r.endColumnIndex ?? ""].join(":");

/**
 * True when `rule` covers the whole of the tab `sheetId`: no row or column bound at all. Google may leave out an
 * all-default range (sheet id 0, no bounds), so no range counts as one; a rule on a named range never does.
 */
function isWholeTab(rule: ProtectedRange, sheetId: number): boolean {
  if (rule.namedRangeId !== undefined) return false;
  const r = rule.range ?? {};
  return (r.sheetId ?? 0) === sheetId && r.startRowIndex === undefined && r.endRowIndex === undefined && r.startColumnIndex === undefined && r.endColumnIndex === undefined;
}

/**
 * What is wrong with one client tab's protection against `CLIENT_PROTECTION`; empty when it matches. The messages
 * name the tab and the open ranges, never an email.
 */
function tabProblems(tab: TabProtection & { title: ClientTab }, ownerEmail: string): string[] {
  const where = `tab "${tab.title}"`;
  if (tab.rules.length === 0) return [`${where} is not protected`];
  if (tab.rules.length > 1) return [`${where} has ${tab.rules.length} protection rules, not one`];
  const [rule] = tab.rules;
  const problems: string[] = [];
  if (!isWholeTab(rule, tab.sheetId)) problems.push(`${where} is protected on part of the tab, not the whole tab`);
  if (rule.warningOnly) problems.push(`${where} is only warning-protected`);
  const owner = ownerEmail.toLowerCase();
  const users = rule.editors?.users ?? [];
  if (users.some((u) => u.toLowerCase() !== owner)) problems.push(`${where} lets someone other than the coaching account edit it`);
  if (!users.some((u) => u.toLowerCase() === owner)) problems.push(`${where} does not list the coaching account as its editor`);
  if ((rule.editors?.groups ?? []).length > 0) problems.push(`${where} lets a group edit it`);
  if (rule.editors?.domainUsersCanEdit) problems.push(`${where} lets everyone in the domain edit it`);

  // Open ranges as multisets of keys, so their order does not matter but a duplicate does.
  const want = CLIENT_PROTECTION[tab.title].map((a1) => gridRange(tab.sheetId, a1));
  const left = new Map<string, number>();
  for (const r of want) left.set(rangeKey(r), (left.get(rangeKey(r)) ?? 0) + 1);
  for (const r of rule.unprotectedRanges ?? []) {
    const n = left.get(rangeKey(r)) ?? 0;
    if (n > 0) left.set(rangeKey(r), n - 1);
    else problems.push(`${where} leaves ${gridRangeA1(r)} open, which the app does not`);
  }
  for (const r of want) {
    const n = left.get(rangeKey(r)) ?? 0;
    if (n === 0) continue;
    left.set(rangeKey(r), n - 1);
    problems.push(`${where} does not leave ${gridRangeA1(r)} open for the client`);
  }
  return problems;
}

/**
 * The exact check of a file's protection, used on read-back: every client tab in `tabs` has exactly one rule, on the
 * whole tab, not warning-only, whose only editor is `ownerEmail` (compared case-insensitively; no group, no domain
 * edit), and whose open ranges are exactly the tab's `CLIENT_PROTECTION` (compared as grid ranges, in any order).
 * Tabs that are not client tabs, and client tabs the file lacks, are left to the tab check.
 */
export function protectionProblems(tabs: readonly TabProtection[], ownerEmail: string): string[] {
  return tabs.flatMap((tab) => (isClientTab(tab.title) ? tabProblems({ ...tab, title: tab.title }, ownerEmail) : []));
}

/**
 * The `spreadsheets.batchUpdate` requests that give every client tab in `tabs` the protection `protectionProblems`
 * checks for. A tab that already matches gets none, so a repeat update leaves protection alone. Any other gets one
 * `deleteProtectedRange` per rule it has, then one `addProtectedRange`: the whole tab, editable by `ownerEmail` only
 * (named explicitly, since Google's default editors are not documented reliably), with the tab's open ranges. They
 * go in the same batch as the cell writes, so Google applies all of it or none. Throws on a rule it cannot delete
 * (one with no id), before anything is sent.
 */
export function protectionRequests(tabs: readonly TabProtection[], ownerEmail: string): SheetsRequest[] {
  return tabs.flatMap((tab) => {
    if (!isClientTab(tab.title) || tabProblems({ ...tab, title: tab.title }, ownerEmail).length === 0) return [];
    const deletes = tab.rules.map((rule) => {
      if (rule.protectedRangeId === undefined) throw new Error(`tab "${tab.title}" has a protection rule with no id, so it cannot be replaced`);
      return { deleteProtectedRange: { protectedRangeId: rule.protectedRangeId } };
    });
    const add = {
      addProtectedRange: {
        protectedRange: {
          range: { sheetId: tab.sheetId },
          description: CLIENT_PROTECTION_DESCRIPTION,
          warningOnly: false,
          editors: { users: [ownerEmail], domainUsersCanEdit: false },
          unprotectedRanges: CLIENT_PROTECTION[tab.title].map((a1) => gridRange(tab.sheetId, a1)),
        },
      },
    };
    return [...deletes, add];
  });
}

/** Thrown by `fileOwnerEmail` when the coaching account does not own the file, so callers can say so in their own words. */
export class NotFileOwner extends Error {
  constructor() {
    super("the coaching account does not own the file, so the app cannot set its protection");
    this.name = "NotFileOwner";
  }
}

/** Thrown by `fileOwnerEmail` for a file in the Drive trash: a write there would look fine and be deleted with the file. */
export class FileInTrash extends Error {
  constructor() {
    super("the file is in the coaching Drive's trash");
    this.name = "FileInTrash";
  }
}

/**
 * The email of the account the token acts as, read as the file's owner: one Drive GET of the file's owners. Refuses
 * (throws `NotFileOwner`) unless that account owns the file, as linking a sheet already requires, since only it can
 * be the sole editor of every rule; and (`FileInTrash`) a file in the trash, as linking does too. Neither message
 * names an account.
 */
export async function fileOwnerEmail(api: GoogleApi, fileId: string): Promise<string> {
  const file = (await api("GET", `${DRIVE}/${fileId}?supportsAllDrives=true&fields=${encodeURIComponent("owners(emailAddress,me),trashed")}`)) as { owners?: { emailAddress?: string; me?: boolean }[]; trashed?: boolean };
  const me = (file.owners ?? []).find((o) => o.me === true);
  if (!me?.emailAddress) throw new NotFileOwner();
  if (file.trashed) throw new FileInTrash();
  return me.emailAddress;
}

/**
 * `text` with every mention of the owner's address (any case) replaced by "the coaching account". Google's error
 * messages about a protection request can echo the editor list, and the address must not reach a page or a log.
 */
export function withoutOwner(text: string, ownerEmail: string | undefined): string {
  if (!ownerEmail) return text;
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // The whole address first, then its local part alone: Google's error text is cut short before it gets here, which
  // can leave only the start of the address.
  const local = ownerEmail.split("@")[0];
  // One pass, so the replacement text is never matched again.
  const parts = local.length >= 3 ? [ownerEmail, local] : [ownerEmail];
  return text.replace(new RegExp(parts.map(escape).join("|"), "gi"), "the coaching account");
}

/** Rethrows `e` with the owner's address taken out of its message (see `withoutOwner`), keeping its class. */
export function hideOwnerIn(e: unknown, ownerEmail: string | undefined): never {
  if (e instanceof Error) e.message = withoutOwner(e.message, ownerEmail);
  throw e;
}
