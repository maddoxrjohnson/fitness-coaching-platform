import type { StepResult } from "@/lib/bring-in/steps";

/** "cellsWritten" as "cells written". */
const countLabel = (key: string) => key.replace(/([A-Z])/g, " $1").toLowerCase();

/**
 * A step's report under its outcome line: what stops the save, the warnings, the counts and the report's lines as the
 * scripts printed them. Long values wrap rather than scroll sideways.
 */
export default function StepResultView({ result }: { result: StepResult }) {
  const counts = Object.entries(result.counts);
  return (
    <div className="flex min-w-0 flex-col gap-3 text-[14px]">
      {result.problems.length > 0 ? (
        <div>
          <p className="m-0 text-[13px] font-semibold">
            {result.problems.length === 1 ? "1 problem" : `${result.problems.length} problems`}
          </p>
          <ul className="dash-err m-0 mt-1 list-disc space-y-1 pl-5 [overflow-wrap:anywhere]">
            {result.problems.map((p, i) => (
              <li key={i}>{p}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {result.warnings.length > 0 ? (
        <div>
          <p className="m-0 text-[13px] font-semibold">
            {result.warnings.length === 1 ? "1 warning" : `${result.warnings.length} warnings`}
          </p>
          <ul className="m-0 mt-1 list-disc space-y-1 pl-5 [overflow-wrap:anywhere]">
            {result.warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {counts.length > 0 ? (
        <ul className="m-0 flex list-none flex-wrap gap-x-5 gap-y-1 p-0 text-[13px]">
          {counts.map(([k, n]) => (
            <li key={k}>
              <span className="dash-muted">{countLabel(k)}</span> <span className="tabular-nums">{n}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {result.lines.length > 0 ? (
        <details open>
          <summary className="cursor-pointer text-[13px] font-semibold">Report, {result.lines.length === 1 ? "1 line" : `${result.lines.length} lines`}</summary>
          <pre className="dash-muted m-0 mt-2 whitespace-pre-wrap text-[12px] leading-[1.5] [overflow-wrap:anywhere]">{result.lines.join("\n")}</pre>
        </details>
      ) : null}
    </div>
  );
}
