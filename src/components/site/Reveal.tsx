"use client";

import { type ReactNode, useEffect, useRef } from "react";
import { motionOn, revealOnce } from "./motion";

/**
 * A block whose parts play once as they arrive: `[data-r]` fades up, `.split` headline words rise. `.sd` and `.sd-w`
 * are scroll-linked in CSS (`animation-timeline: view()`); where that is unsupported they play once here instead. Each
 * block sets up its own reveals when it mounts, so a section streamed in later (Pricing) still gets them.
 */
export default function Reveal({ className, children }: { className?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!ref.current || !motionOn()) return;
    const sel = CSS.supports("animation-timeline: view()") ? "[data-r], .split" : "[data-r], .split, .sd, .sd-w";
    return revealOnce([...ref.current.querySelectorAll(sel)]);
  }, []);
  return (
    <div ref={ref} className={className}>
      {children}
    </div>
  );
}
