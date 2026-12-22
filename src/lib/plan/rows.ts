/**
 * Moving and clearing a row of the plan editor's lists (exercises, supplements, key dates), as the path/value pairs the
 * form's `set` takes. `list` is the list's path (`supplements.rows`) and `fields` every field a row has, so a row moves
 * whole and nothing is left behind.
 */
type Pairs = [string, string][];

/** The pairs that exchange rows `i` and `j`; `get` reads a form value by path. */
export const rowSwapPairs = (get: (path: string) => string, list: string, fields: readonly string[], i: number, j: number): Pairs =>
  fields.flatMap((f): Pairs => [
    [`${list}.${i}.${f}`, get(`${list}.${j}.${f}`)],
    [`${list}.${j}.${f}`, get(`${list}.${i}.${f}`)],
  ]);

/** The pairs that empty row `i`. */
export const rowClearPairs = (list: string, fields: readonly string[], i: number): Pairs => fields.map((f) => [`${list}.${i}.${f}`, ""]);
