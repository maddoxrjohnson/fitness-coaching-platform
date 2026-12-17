import type { ReactNode } from "react";
import StatusBadge from "../StatusBadge";

/** Where a step stands, from `bringInState`: locked (with what comes first), ready to run, or done (dated when known). */
export type StepStatus = { kind: "locked"; first: string } | { kind: "ready" } | { kind: "done"; at: string | null } | { kind: "note"; text: string };

/** The status line under a step's heading: "Done" and its date, or what to do first. */
export function StatusLine({ status }: { status: StepStatus }) {
  if (status.kind === "done") {
    return (
      <p className="m-0 flex flex-wrap items-center gap-2 text-[13px]">
        <StatusBadge status="done" />
        {status.at ? <span className="dash-muted">{status.at}</span> : null}
      </p>
    );
  }
  if (status.kind === "locked") return <p className="dash-muted m-0 text-[13px]">{status.first}</p>;
  if (status.kind === "note") return <p className="dash-muted m-0 text-[13px]">{status.text}</p>;
  return null;
}

/** One numbered step of the page: its heading, where it stands, what it does, and its controls unless locked. */
export default function StepFrame({
  n,
  title,
  status,
  about,
  children,
  level = 2,
}: {
  n?: number;
  title: string;
  status: StepStatus;
  about?: ReactNode;
  children?: ReactNode;
  level?: 2 | 3;
}) {
  const Heading = level === 2 ? "h2" : "h3";
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <Heading className={level === 2 ? "m-0 text-[16px] font-semibold" : "m-0 text-[14px] font-semibold"}>
        {n ? `${n}. ` : ""}
        {title}
      </Heading>
      <StatusLine status={status} />
      {about ? <div className="dash-muted m-0 max-w-[60ch] text-[13px]">{about}</div> : null}
      {status.kind === "locked" ? null : children}
    </div>
  );
}
