"use client";

import { useLayoutEffect } from "react";
import { freezeSv } from "./motion";

/**
 * Holds the home page's viewport-sized heights still while it scrolls: sets `--sv` (one `svh` in px, kept on a mid-scroll
 * resize; see svAdopt) for the CSS. See freezeSv in motion.ts. A layout effect: back on the home page after the screen
 * turned elsewhere, `--sv` and `sv-tall` are corrected before paint and before the router's own layout effect scrolls to
 * a hash such as /#pricing, which would otherwise land on the old heights.
 */
export default function StableViewport() {
  useLayoutEffect(() => freezeSv(), []);
  return null;
}
