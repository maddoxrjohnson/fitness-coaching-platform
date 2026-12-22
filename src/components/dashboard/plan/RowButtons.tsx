import { rowClearPairs, rowSwapPairs } from "@/lib/plan/rows";

/** Up, Down and Clear for one row of a list in the plan editor (exercises, supplements, key dates). */
export default function RowButtons({
  get,
  set,
  list,
  fields,
  row,
  count,
  name,
  idPrefix,
}: {
  get: (path: string) => string;
  set: (...pairs: [string, string][]) => void;
  /** The list's path in the form's values (`supplements.rows`), and every field a row has, the first on screen first. */
  list: string;
  fields: readonly string[];
  /** This row, from 0, of the `count` the list always has. */
  row: number;
  count: number;
  /** What a row holds, for the buttons' labels: "supplement". */
  name: string;
  idPrefix: string;
}) {
  const buttonId = (i: number, up: boolean) => `${idPrefix}-move-${up ? "up" : "down"}-${i}`;
  const move = (up: boolean) => {
    const to = up ? row - 1 : row + 1;
    set(...rowSwapPairs(get, list, fields, row, to));
    // Keep the focus on the row that moved, so pressing again moves it another row instead of back. At either end the
    // same button is disabled, so the focus goes to the row's other one.
    const same = up ? to > 0 : to < count - 1;
    const id = buttonId(to, same ? up : !up);
    requestAnimationFrame(() => document.getElementById(id)?.focus());
  };
  const clear = () => {
    set(...rowClearPairs(list, fields, row));
    // Clear disables itself once the row is empty, which would drop the focus to the page; keep it on the row instead.
    requestAnimationFrame(() => document.querySelector<HTMLInputElement>(`input[name="${list}.${row}.${fields[0]}"]`)?.focus());
  };
  return (
    <div className="flex gap-1.5">
      <button
        type="button"
        className="dash-btn dash-btn-ghost !h-[36px] !px-3"
        id={buttonId(row, true)}
        disabled={row === 0}
        onClick={() => move(true)}
        aria-label={`Move ${name} ${row + 1} up`}
      >
        Up
      </button>
      <button
        type="button"
        className="dash-btn dash-btn-ghost !h-[36px] !px-3"
        id={buttonId(row, false)}
        disabled={row === count - 1}
        onClick={() => move(false)}
        aria-label={`Move ${name} ${row + 1} down`}
      >
        Down
      </button>
      <button
        type="button"
        className="dash-btn dash-btn-ghost !h-[36px] !px-3"
        disabled={fields.every((f) => get(`${list}.${row}.${f}`).trim() === "")}
        onClick={clear}
        aria-label={`Clear ${name} ${row + 1}`}
      >
        Clear
      </button>
    </div>
  );
}
