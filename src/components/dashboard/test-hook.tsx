import { useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * What a hook returns for each step in turn, its state kept from one to the next, for tests without a browser. Each step
 * renders twice, so state the hook sets while rendering has settled.
 */
export function runHook<S, R>(steps: S[], hook: (step: S) => R): R[] {
  const out: R[] = [];
  function Probe() {
    const [n, setN] = useState(0);
    const i = Math.floor(n / 2);
    out[i] = hook(steps[i]);
    if (n < steps.length * 2 - 1) setN(n + 1);
    return null;
  }
  renderToStaticMarkup(<Probe />);
  return out;
}
