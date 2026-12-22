import { dashboardWarnings } from "@/lib/plan/dashboard";
import { dayNotesWarnings } from "@/lib/plan/day-notes";
import type { FieldChange } from "@/lib/plan/diff";
import { type DayNames, changeLabel, fieldLabel } from "@/lib/plan/labels";
import { type SectionId, listTitles } from "@/lib/plan/sections";
import { standardTextsWarnings } from "@/lib/plan/standard-texts";
import { supplementsWarnings } from "@/lib/plan/supplements";
import { trainingWarnings } from "@/lib/plan/training";
import type { Plan, PlanMode } from "@/lib/plan/types";

/** What saving will change, field by field, with what the list cannot say by itself about the client's sheet below it. */
export default function PlanChanges({
  saved,
  plan,
  changes,
  names,
  fixIds,
  mode,
}: {
  saved: Plan;
  /** The form's values as a plan, or null while anything in the form needs a fix. */
  plan: Plan | null;
  changes: FieldChange[];
  names: DayNames;
  /** The sections that need a fix. */
  fixIds: SectionId[];
  mode: PlanMode;
}) {
  const warnings: [string, string[]][] =
    plan && changes.length > 0
      ? [
          ["Training warnings", trainingWarnings(saved, plan)],
          ["Supplements warnings", supplementsWarnings(saved, plan)],
          ["Day notes warnings", dayNotesWarnings(saved, plan)],
          ["Dashboard details warnings", dashboardWarnings(saved, plan)],
          ["Standard texts warnings", standardTextsWarnings(saved, plan)],
        ]
      : [];
  return (
    <section>
      <h2 className="m-0 mb-2 text-[16px] font-semibold">What will change</h2>
      {changes.length === 0 ? (
        <p className="dash-muted m-0">
          {plan
            ? "No changes."
            : fixIds.length > 0
              ? `Fix the fields marked in ${listTitles(fixIds, mode)} first.`
              : "Fix the highlighted fields to see the changes."}
        </p>
      ) : (
        <ul className="m-0 list-none p-0">
          {changes.map((c) => (
            <li key={c.fieldPath}>
              {fieldLabel(c.fieldPath, names)}{" "}
              <span className="dash-muted">
                {changeLabel(c.fieldPath, c.oldValue, c.newValue, names)}
              </span>
            </li>
          ))}
        </ul>
      )}
      {warnings.map(([label, lines]) =>
        lines.length > 0 ? (
          <ul key={label} className="dash-err m-0 mt-3 list-none p-0" aria-label={label}>
            {lines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        ) : null,
      )}
    </section>
  );
}
