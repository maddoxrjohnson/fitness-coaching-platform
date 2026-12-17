import type { ReactNode } from "react";
import type { SectionId } from "@/lib/plan/sections";

/**
 * One collapsible section of the plan editor. The whole header row is the toggle, its badges read with the title
 * ("Training, Edited, collapsed"). The content stays mounted while closed, so it keeps its own state and is still posted.
 * No open or close animation: the dashboard animates only hover and focus.
 */
export default function PlanSection({
  id,
  title,
  open,
  onToggle,
  edited,
  needsFix,
  children,
}: {
  id: SectionId;
  title: string;
  open: boolean;
  onToggle: () => void;
  /** The section holds a value that differs from the saved plan. */
  edited: boolean;
  /** The section holds a field with an error. */
  needsFix: boolean;
  children: ReactNode;
}) {
  const contentId = `plan-section-${id}`;
  return (
    <section className="flex flex-col gap-4">
      <h2 className="m-0 text-[16px] font-semibold">
        <button
          type="button"
          className="flex w-full cursor-pointer flex-wrap items-center gap-2 text-left"
          aria-expanded={open}
          aria-controls={contentId}
          data-needs-fix={needsFix || undefined}
          onClick={onToggle}
        >
          <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true" className={open ? "rotate-90" : undefined}>
            <path d="M3 1.5 6.5 5 3 8.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span>{title}</span>
          {edited ? <span className="dash-badge font-normal">Edited</span> : null}
          {needsFix ? (
            <span className="dash-badge inline-flex items-center gap-1.5 font-normal">
              <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true">
                <path d="M5 1 9.5 9H0.5Z" fill="currentColor" />
              </svg>
              Needs a fix
            </span>
          ) : null}
        </button>
      </h2>
      <div id={contentId} hidden={!open}>
        {children}
      </div>
    </section>
  );
}
