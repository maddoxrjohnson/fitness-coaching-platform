"use client";

import type { ReactNode } from "react";
import { supplementClearPairs, supplementSwapPairs } from "@/lib/plan/supplements";
import { MAX_SUPPLEMENTS, SUPPLEMENT_FIELDS, type SupplementField } from "@/lib/plan/types";

/** The Supplements tab's six columns, in its order and with its headings, with the width each gets in the editor. */
const COLUMNS: [SupplementField, string, string][] = [
  ["name", "Supplement", "min-w-[180px]"],
  ["dosage", "Daily dosage", "w-[110px]"],
  ["timing", "Timing", "w-[120px]"],
  ["withFood", "With / without food", "w-[130px]"],
  ["notes", "Notes", "min-w-[200px]"],
  ["link", "Link", "min-w-[180px]"],
];

const NAMES_LIST = "supplement-names";
const MANAGED = "supplements.managed";
const moveButtonId = (i: number, up: boolean) => `supplements-move-${up ? "up" : "down"}-${i}`;

type FieldExtra = { inputMode?: "decimal" | "text"; list?: string };

/**
 * The plan editor's supplement list: what the client sheet's Supplements tab holds. The plan form keeps the state and
 * submits it; this only reads and sets the form's values by path (`supplements.rows.0.name`).
 */
export default function SupplementsSection({
  get,
  set,
  field,
  errors,
  supplementNames,
}: {
  get: (path: string) => string;
  set: (...pairs: [string, string][]) => void;
  field: (path: string, label?: string, extra?: FieldExtra) => ReactNode;
  errors: Record<string, string>;
  /** Names already used in any client's plan, offered as suggestions; any other text is fine too. */
  supplementNames: string[];
}) {
  const managed = get(MANAGED) === "true";
  const row = (i: number) => `supplements.rows.${i}`;
  const rowValues = (i: number) => SUPPLEMENT_FIELDS.map((f) => get(`${row(i)}.${f}`));
  const isEmpty = (i: number) => rowValues(i).every((v) => v.trim() === "");
  const swap = (i: number, j: number) => {
    set(...supplementSwapPairs(get, i, j));
    // Keep the focus on the supplement that moved, so pressing again moves it another row instead of back. At either
    // end the same button is disabled, so the focus goes to the row's other one.
    const up = j < i;
    const same = (up && j > 0) || (!up && j < MAX_SUPPLEMENTS - 1);
    const id = moveButtonId(j, same ? up : !up);
    requestAnimationFrame(() => document.getElementById(id)?.focus());
  };

  const clear = (i: number) => {
    set(...supplementClearPairs(i));
    // Clear disables itself once the row is empty, which would drop the focus to the page; keep it on the row instead.
    requestAnimationFrame(() => document.querySelector<HTMLInputElement>(`input[name="${row(i)}.name"]`)?.focus());
  };

  return (
    <div className="flex flex-col gap-4">

      <div className="flex max-w-[720px] flex-col gap-1">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={managed}
            onChange={(e) => set([MANAGED, e.target.checked ? "true" : "false"])}
            aria-invalid={errors[MANAGED] ? true : undefined}
            aria-describedby={errors[MANAGED] ? `supplements-managed-note err-${MANAGED}` : "supplements-managed-note"}
          />
          Write this list to the client&apos;s sheet
        </label>
        <p id="supplements-managed-note" className="dash-muted m-0 text-[13px]">
          {managed
            ? "On: Update sheet writes this to the Supplements tab."
            : "Off: the sheet's Supplements tab is left alone. Saved here, not written."}
        </p>
        {errors[MANAGED] ? (
          <div id={`err-${MANAGED}`} className="dash-err">
            {errors[MANAGED]}
          </div>
        ) : null}
      </div>

      <div className="overflow-x-auto">
        <table className="dash-table min-w-[960px]">
          <thead>
            <tr>
              <th scope="col">#</th>
              {COLUMNS.map(([key, label]) => (
                <th key={key} scope="col">
                  {label}
                </th>
              ))}
              <th scope="col">Row</th>
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: MAX_SUPPLEMENTS }, (_, i) => (
              <tr key={i}>
                <th scope="row" className="dash-muted w-[28px]">
                  {i + 1}
                </th>
                {COLUMNS.map(([key, label, width]) => (
                  <td key={key} className={width}>
                    {field(`${row(i)}.${key}`, `Supplement ${i + 1} ${key === "name" ? "name" : label.toLowerCase()}`, {
                      inputMode: "text",
                      list: key === "name" ? NAMES_LIST : undefined,
                    })}
                  </td>
                ))}
                <td className="whitespace-nowrap">
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      className="dash-btn dash-btn-ghost !h-[36px] !px-3"
                      id={moveButtonId(i, true)}
                      disabled={i === 0}
                      onClick={() => swap(i, i - 1)}
                      aria-label={`Move supplement ${i + 1} up`}
                    >
                      Up
                    </button>
                    <button
                      type="button"
                      className="dash-btn dash-btn-ghost !h-[36px] !px-3"
                      id={moveButtonId(i, false)}
                      disabled={i === MAX_SUPPLEMENTS - 1}
                      onClick={() => swap(i, i + 1)}
                      aria-label={`Move supplement ${i + 1} down`}
                    >
                      Down
                    </button>
                    <button
                      type="button"
                      className="dash-btn dash-btn-ghost !h-[36px] !px-3"
                      disabled={isEmpty(i)}
                      onClick={() => clear(i)}
                      aria-label={`Clear supplement ${i + 1}`}
                    >
                      Clear
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <datalist id={NAMES_LIST}>
        {supplementNames.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
    </div>
  );
}
