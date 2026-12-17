"use client";

import { useLayoutEffect, useState } from "react";

/**
 * The importer's terminal commands, folded away: closed on every visit, a return to the kept page included. The same
 * disclosure as a plan editor section (button inside the heading, decorative chevron, content mounted but hidden, no animation).
 */
export default function ImporterCommands({ commands }: { commands: { what: string; command: string }[] }) {
  const [open, setOpen] = useState(false);
  // Next keeps a left page mounted but hidden (cacheComponents), so a return is a new visit: close it when hidden.
  useLayoutEffect(() => () => setOpen(false), []);
  const contentId = "importer-commands";
  return (
    <section className="mt-2 flex flex-col gap-2">
      <h3 className="m-0 text-[13px] font-semibold">
        <button
          type="button"
          className="flex w-full cursor-pointer flex-wrap items-center gap-2 text-left"
          aria-expanded={open}
          aria-controls={contentId}
          onClick={() => setOpen((o) => !o)}
        >
          <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true" className={open ? "rotate-90" : undefined}>
            <path d="M3 1.5 6.5 5 3 8.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span>Importer commands</span>
        </button>
      </h3>
      <div id={contentId} hidden={!open}>
        <p className="dash-muted m-0 mb-2 text-[13px]">Run from the project folder.</p>
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {commands.map((c) => (
            <li key={c.command} className="text-[13px]">
              <span className="dash-muted">{c.what}</span>
              <code className="mt-0.5 block break-all text-[12px]">{c.command}</code>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
