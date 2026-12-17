/**
 * The Food Menu's ADDED SEASONING and TSP OPTIONS blocks, which the day tabs use for the per-meal
 * ADDED SALT / ADDED NO SALT boxes.
 *
 * Template semantics replicated here (day-tab N26/N27 formulas):
 *  - the seasoning rows are positional: the first row is the salt (only its sodium is used) and the
 *    second is the salt substitute (only its potassium is used);
 *  - the box value is looked up in the TSP table with MATCH(...,0): exact, case-insensitive text, and an
 *    unknown or blank value adds 0 (IFERROR(...,0));
 *  - the day tabs read fixed cells (two seasoning rows, eight TSP rows), so only that many rows are kept;
 *  - added minerals = teaspoons / 0.25 * mg per 1/4 tsp.
 */

type Cell = string | number | null | undefined;

export type ParsedSeasoning = {
  name: string;
  sodiumMgPerQuarterTsp: number | null;
  potassiumMgPerQuarterTsp: number | null;
  source: string | null;
};

export type TspOption = { label: string; teaspoons: number };

export type SeasoningBlocks = { seasonings: ParsedSeasoning[]; tspOptions: TspOption[] };

export const MAX_SEASONINGS = 2;
export const MAX_TSP_OPTIONS = 8;

const text = (v: Cell): string => (v === null || v === undefined ? "" : String(v).trim());

function num(v: Cell): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const t = text(v);
  if (t === "") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** Reads the data rows under the block whose title starts with `title`, after its `header` row, until a blank col A. */
function blockRows(rows: readonly (readonly Cell[])[], title: string, header: string): (readonly Cell[])[] {
  const start = rows.findIndex((r) => text(r[0]).toUpperCase().startsWith(title));
  if (start < 0) return [];
  let i = start + 1;
  if (text(rows[i]?.[0]).toLowerCase() === header) i++;
  else return [];
  const out: (readonly Cell[])[] = [];
  for (; i < rows.length && text(rows[i][0]) !== ""; i++) out.push(rows[i]);
  return out;
}

export function parseSeasoningBlocks(rows: readonly (readonly Cell[])[]): SeasoningBlocks {
  const seasonings = blockRows(rows, "ADDED SEASONING", "seasoning").slice(0, MAX_SEASONINGS).map((r) => ({
    name: text(r[0]),
    sodiumMgPerQuarterTsp: num(r[1]),
    potassiumMgPerQuarterTsp: num(r[2]),
    source: text(r[10]) || null,
  }));
  const tspOptions: TspOption[] = [];
  for (const r of blockRows(rows, "TSP OPTIONS", "amount (tsp)").slice(0, MAX_TSP_OPTIONS)) {
    const teaspoons = num(r[1]);
    if (teaspoons !== null) tspOptions.push({ label: text(r[0]), teaspoons });
  }
  return { seasonings, tspOptions };
}

export type Seasoning = Pick<ParsedSeasoning, "sodiumMgPerQuarterTsp" | "potassiumMgPerQuarterTsp">;

/** Teaspoons for a box value, like INDEX/MATCH on the TSP table: exact text (no trimming), unknown or blank is 0. */
export function teaspoonsFor(options: readonly TspOption[], value: string | number | null | undefined): number {
  const v = value === null || value === undefined ? "" : String(value).toLowerCase();
  return options.find((o) => o.label.toLowerCase() === v)?.teaspoons ?? 0;
}

/** Sodium from the ADDED SALT box (first seasoning, sodium only). */
export function addedSaltSodiumMg(options: readonly TspOption[], salt: Seasoning | undefined, value: string | number | null | undefined): number {
  return (teaspoonsFor(options, value) / 0.25) * (salt?.sodiumMgPerQuarterTsp ?? 0);
}

/** Potassium from the ADDED NO SALT box (second seasoning, potassium only). */
export function addedNoSaltPotassiumMg(options: readonly TspOption[], noSalt: Seasoning | undefined, value: string | number | null | undefined): number {
  return (teaspoonsFor(options, value) / 0.25) * (noSalt?.potassiumMgPerQuarterTsp ?? 0);
}

/** What the plan math needs: the TSP table, the salt (first seasoning) and the salt substitute (second). */
export type SeasoningSet = { tspOptions: readonly TspOption[]; salt?: Seasoning; noSalt?: Seasoning };

export const seasoningSetOf = (b: SeasoningBlocks): SeasoningSet => ({
  tspOptions: b.tspOptions,
  salt: b.seasonings[0],
  noSalt: b.seasonings[1],
});

/** The importer must not report success with a block missing: every added-salt value would silently be 0. */
export function assertSeasoningBlocks(b: SeasoningBlocks): void {
  if (b.seasonings.length < MAX_SEASONINGS) throw new Error(`expected ${MAX_SEASONINGS} seasoning rows, found ${b.seasonings.length}`);
  if (b.tspOptions.length === 0) throw new Error("found no TSP OPTIONS rows");
}
