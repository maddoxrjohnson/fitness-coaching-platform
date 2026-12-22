"use client";

import { MAX_SUPPLEMENTS, SUPPLEMENT_FIELDS, type SupplementField } from "@/lib/plan/types";
import { ManagedSwitch, type PlanEditor, PlanInput } from "./fields";
import RowButtons from "./RowButtons";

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
const ROWS = "supplements.rows";

/**
 * The plan editor's supplement list: what the client sheet's Supplements tab holds. The plan form keeps the state and
 * submits it; this only reads and sets the form's values by path (`supplements.rows.0.name`).
 */
export default function SupplementsSection({
  supplementNames,
  ...editor
}: PlanEditor & {
  /** Names already used in any client's plan, offered as suggestions; any other text is fine too. */
  supplementNames: string[];
}) {
  return (
    <div className="flex flex-col gap-4">
      <ManagedSwitch
        {...editor}
        path="supplements.managed"
        label="Write this list to the client's sheet"
        noteId="supplements-managed-note"
        on="On: Update sheet writes this to the Supplements tab."
        off="Off: the sheet's Supplements tab is left alone. Saved here, not written."
      />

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
                    <PlanInput
                      {...editor}
                      path={`${ROWS}.${i}.${key}`}
                      label={`Supplement ${i + 1} ${key === "name" ? "name" : label.toLowerCase()}`}
                      kind="text"
                      list={key === "name" ? NAMES_LIST : undefined}
                    />
                  </td>
                ))}
                <td className="whitespace-nowrap">
                  <RowButtons {...editor} list={ROWS} fields={SUPPLEMENT_FIELDS} row={i} count={MAX_SUPPLEMENTS} name="supplement" idPrefix="supplements" />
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
