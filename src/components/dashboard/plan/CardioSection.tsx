import { type PlanEditor, PlanInput } from "./fields";

const NUMBERS: [string, string][] = [
  ["weeklyMinutes", "Minutes per week"],
  ["sessionsPerWeek", "Sessions per week"],
  ["minutesPerSession", "Minutes per session"],
  ["stepGoal", "Daily step goal"],
];

/** The plan editor's cardio and steps. */
export default function CardioSection(editor: PlanEditor) {
  return (
    <>
      <div className="grid max-w-[620px] grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-4">
        {NUMBERS.map(([key, label]) => (
          <label key={key} className="flex flex-col gap-1">
            <span className="dash-muted text-[13px]">{label}</span>
            <PlanInput {...editor} path={`cardio.${key}`} label={`Cardio ${label}`} />
          </label>
        ))}
      </div>
      <label className="mt-4 flex max-w-[620px] flex-col gap-1">
        <span className="dash-muted text-[13px]">Cardio notes (shown to the client)</span>
        <PlanInput {...editor} path="cardio.notes" label="Cardio notes" kind="text" />
      </label>
    </>
  );
}
