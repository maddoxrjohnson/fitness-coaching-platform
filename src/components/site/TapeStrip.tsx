"use client";

import { type ReactNode, useEffect, useState } from "react";
import { motionOn } from "./motion";

/**
 * The tape's moving strip (`aria-hidden`, since it repeats and moves; the page gives screen readers its items once)
 * and the button that stops it (WCAG 2.2.2). Maddox wanted no button in view, so it shows only with keyboard focus. The
 * strip moves only under `html.m`, and the button is there only then; a mouse over the strip pauses it too.
 */
export default function TapeStrip({ children }: { children: ReactNode }) {
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    motionOn();
  }, []);
  return (
    <div className={paused ? "tape-row paused" : "tape-row"}>
      <div className="tape" aria-hidden="true">
        {children}
      </div>
      <button type="button" className="tape-btn" onClick={() => setPaused(!paused)}>
        {paused ? "Play" : "Pause"}
        <span className="sr-only"> the moving strip</span>
      </button>
    </div>
  );
}
