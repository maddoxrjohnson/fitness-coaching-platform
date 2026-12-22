import { dayNameIn, thirdDayOn } from "@/lib/plan/form";
import { DIETS, WEEKDAYS, WEEKDAY_NAMES } from "@/lib/plan/types";
import { type PlanEditor, PlanSelect } from "./fields";

/** The plan editor's weekly rotation: each weekday's day type, and whether it is a training day. */
export default function RotationSection(editor: PlanEditor) {
  const hidden = (diet: string) => diet === "refeed" && !thirdDayOn(editor.get);
  return (
    <table className="dash-table max-w-[520px]">
      <thead>
        <tr>
          <th scope="col">Day</th>
          <th scope="col">Day type</th>
          <th scope="col">Training</th>
        </tr>
      </thead>
      <tbody>
        {WEEKDAYS.map((w) => (
          <tr key={w}>
            <th scope="row">{WEEKDAY_NAMES[w]}</th>
            <td>
              <PlanSelect {...editor} path={`rotation.${w}.diet`} label={`${WEEKDAY_NAMES[w]} day type`}>
                {DIETS.map((d) => (
                  <option key={d} value={d} disabled={hidden(d)}>
                    {dayNameIn(editor.get, d)}
                    {hidden(d) ? " (hidden)" : ""}
                  </option>
                ))}
              </PlanSelect>
            </td>
            <td>
              <PlanSelect {...editor} path={`rotation.${w}.training`} label={`${WEEKDAY_NAMES[w]} training`}>
                <option value="train">Train</option>
                <option value="rest">Rest</option>
              </PlanSelect>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
