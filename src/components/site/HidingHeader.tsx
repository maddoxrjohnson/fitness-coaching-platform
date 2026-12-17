"use client";

import { type ReactNode, useEffect, useRef } from "react";
import { headerStep } from "./motion";

/**
 * The home page's sticky header: it slides away on the way down and returns on the way up or when it gets focus. While
 * the method's phone hold is pinned (html.ph-pin, set by HeldStory), the CSS keeps it away even on the way up, unless
 * keyboard focus is in it (.kb).
 */
export default function HidingHeader({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const hd = ref.current;
    if (!hd) return;
    let state = { lastY: window.scrollY, hidden: false };
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        state = headerStep(state.lastY, window.scrollY, state.hidden);
        // Never hide while keyboard focus is inside it (Space or Page Down from a header link). Only :focus-visible:
        // a mouse click also leaves focus on the link, and the header must still hide after that.
        const kb = !!hd.querySelector(":focus-visible");
        if (state.hidden && kb) state = { ...state, hidden: false };
        hd.classList.toggle("up", state.hidden);
        hd.classList.toggle("kb", kb);
      });
    };
    const onFocus = (e: FocusEvent) => {
      state = { ...state, hidden: false };
      hd.classList.remove("up");
      if (e.target instanceof Element && e.target.matches(":focus-visible")) hd.classList.add("kb");
    };
    const onBlur = (e: FocusEvent) => {
      if (!(e.relatedTarget instanceof Node && hd.contains(e.relatedTarget))) hd.classList.remove("kb");
    };
    // Tab may move focus into the hidden header, and the browser would scroll the page up to bring the off-screen link
    // into view. Show it first, with no slide, so it is already in place when focus arrives (on phones, over the hold too).
    const onKey = (e: KeyboardEvent) => {
      const pinned = document.documentElement.classList.contains("ph-pin") && !hd.classList.contains("kb");
      if (e.key !== "Tab" || !(state.hidden || pinned)) return;
      state = { ...state, hidden: false };
      hd.style.transition = "none";
      hd.classList.remove("up");
      hd.classList.add("kb");
      void hd.offsetHeight;
      hd.style.transition = "";
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    hd.addEventListener("focusin", onFocus);
    hd.addEventListener("focusout", onBlur);
    document.addEventListener("keydown", onKey, true);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
      hd.removeEventListener("focusin", onFocus);
      hd.removeEventListener("focusout", onBlur);
      document.removeEventListener("keydown", onKey, true);
    };
  }, []);
  return (
    <header ref={ref} className="hd">
      {children}
    </header>
  );
}
