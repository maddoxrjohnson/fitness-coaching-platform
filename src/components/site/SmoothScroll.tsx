"use client";

import "lenis/dist/lenis.css";
import type Lenis from "lenis";
import { useEffect } from "react";

/** Lenis runs only with a fine pointer on a wide screen, and never with reduced motion (checked live). */
const WHEN = "(pointer: fine) and (min-width: 960px) and (prefers-reduced-motion: no-preference)";

/**
 * Smooth scroll on the home page (brand guide, "Motion"). In-page links land 84 px above their target, below the
 * header, and the logo's link goes to the top. A link opened from the keyboard keeps the browser's own jump, so focus
 * moves with it. Lenis loads only when it is used.
 */
export default function SmoothScroll() {
  useEffect(() => {
    const mq = window.matchMedia(WHEN);
    let lenis: Lenis | null = null;
    let alive = true;
    const onClick = (e: MouseEvent) => {
      const a = (e.target as Element).closest?.('a[href^="#"]');
      if (!lenis || !a || e.detail === 0 || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const id = a.getAttribute("href")!;
      if (id === "#top") {
        e.preventDefault();
        lenis.scrollTo(0);
        return;
      }
      const target = id.length > 1 ? document.getElementById(id.slice(1)) : null;
      if (!target) return;
      e.preventDefault();
      // Lenis subtracts the root's scroll-padding-top (84 px on the home page), so no offset here.
      lenis.scrollTo(target);
    };
    const apply = async () => {
      if (mq.matches && !lenis) {
        const { default: L } = await import("lenis");
        if (!alive || !mq.matches || lenis) return;
        lenis = new L({ duration: 1.1, autoRaf: true });
      } else if (!mq.matches && lenis) {
        lenis.destroy();
        lenis = null;
      }
    };
    void apply();
    mq.addEventListener("change", apply);
    document.addEventListener("click", onClick);
    return () => {
      alive = false;
      mq.removeEventListener("change", apply);
      document.removeEventListener("click", onClick);
      lenis?.destroy();
      lenis = null;
    };
  }, []);
  return null;
}
