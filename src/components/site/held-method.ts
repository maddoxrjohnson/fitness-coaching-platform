import {
  COUNT_STATE,
  type CountFrame,
  type Quad,
  countFrame,
  progressOf,
  stateAt,
  stateFromScroll,
  stripTargets,
  tweenAt,
} from "./motion";

/** The slip a count runs on: the held slip, or the Nutrition step's own slip in the stacked layout. */
export type Target = "held" | "stacked";

/** Which held layout is in force: large screens (progress in quarters) or phones (whole steps of 75svh). */
export type Held = "desk" | "phone";

export type MethodValues = { rows: Quad[]; totals: Quad; after: Quad };

/** In ms: a row starts every `stagger`, counts over `row`; the strip moves over `totals`. */
export type MethodTiming = { stagger: number; row: number; totals: number };

/** Everything the method's motion does to the page, so the logic below runs (and is tested) without a DOM. */
export interface MethodPort {
  /** The held CSS in force (HELD_MEDIA, or PHONE_MEDIA with html.sv-tall; with html.m), or null where the method stacks. */
  held(): Held | null;
  reducedMotion(): boolean;
  viewport(): number;
  /** The section's box: the one layout read per scroll frame while held. */
  sectionRect(): { top: number; height: number };
  /** The top of the Nutrition step's own slip. */
  ownTop(): number;
  /** Follow the held layout's size changes (the arrow's places; on phones the slip's scale and the step), or stop. */
  trackLayout(held: Held | null): void;
  /** On phones: the step's height in px, last measured from an element sized 75svh (in --sv, frozen at load). */
  step(): number;
  /** On phones: the pinned content's height in px (100svh in --sv, not innerHeight), last measured on resize. */
  pinHeight(): number;
  /** On phones: the hold is pinned (the header stays away), or not. */
  pin(on: boolean): void;
  listenScroll(on: boolean): void;
  /** Call `onVisible` once the Nutrition step's own slip is 35% into the screen; null stops watching. */
  watchOwn(onVisible: (() => void) | null): void;
  /** A count frame on a slip's rows (and, for the stacked slip, its strip). */
  paint(target: Target, f: CountFrame): void;
  /** On while a slip's numbers are zeroed or counting (its stamp hidden); off once they are final. */
  counting(target: Target, on: boolean): void;
  /** The held state on show (-1: none), with the strip's label, or null where the strip hides. */
  showState(s: number, strip: { label: string } | null): void;
  writeStrip(v: Quad): void;
  frame(cb: (now: number) => void): number;
  cancel(id: number): void;
  now(): number;
}

/**
 * The held method, the meal count and the totals strip (brand guide, "The held method"). The layout itself is CSS;
 * `apply` picks the behaviour that goes with it (call it again whenever the media queries change), `scroll` is the held scroll listener, `stop` settles everything
 * to the final numbers. A count zeroes its numbers only if its slip is still below the screen, and runs at most once:
 * held, the first time Nutrition is the state; stacked, when the Nutrition step's own slip comes into view.
 */
export function methodMotion(port: MethodPort, values: MethodValues, timing: MethodTiming) {
  const strips = stripTargets(values);
  let held: Held | null = null;
  let st = -1;
  let cur: Quad = values.totals;
  let live: Quad = values.totals; // the count's latest totals, kept while the strip shows something else
  let fresh = false; // the first state after holding jumps to its numbers instead of tweening
  let started = false;
  let armed: Target | null = null;
  let countId = 0;
  let stripId = 0;
  let scrollId = 0;

  const frameAt = (t: number) => countFrame(t, values.rows, values.totals, timing.stagger, timing.row);
  // The held strip follows the count only on Nutrition: never on Adjust, which shows its own numbers, and not while
  // hidden (Sign up, Training), where it would change under the fade-out. Arriving on Nutrition mid-count picks up
  // the count's latest totals.
  const show = (target: Target, f: CountFrame) => {
    port.paint(target, f);
    if (target !== "held") return;
    live = f.totals;
    if (st === COUNT_STATE) {
      port.cancel(stripId);
      cur = live;
      port.writeStrip(cur);
    }
  };
  const finish = (target: Target) => {
    armed = null;
    port.counting(target, false);
  };
  const arm = (target: Target) => {
    armed = target;
    port.counting(target, true);
    show(target, frameAt(0));
  };
  const run = (target: Target) => {
    started = true;
    const t0 = port.now();
    const step = (now: number) => {
      const f = frameAt(now - t0);
      show(target, f);
      if (f.done) finish(target);
      else countId = port.frame(step);
    };
    countId = port.frame(step);
  };
  // Stop any count where it is and print the final numbers.
  const settle = () => {
    port.cancel(countId);
    if (!armed) return;
    const target = armed;
    show(target, frameAt(Infinity));
    finish(target);
  };
  const tween = (to: Quad) => {
    port.cancel(stripId);
    const from = cur;
    const t0 = port.now();
    const step = (now: number) => {
      const t = (now - t0) / timing.totals;
      cur = tweenAt(from, to, t);
      port.writeStrip(cur);
      if (t < 1) stripId = port.frame(step);
    };
    stripId = port.frame(step);
  };
  const setState = (s: number) => {
    if (s === st) return;
    st = s;
    const x = strips[s];
    port.showState(s, x);
    const jump = fresh;
    fresh = false;
    if (!x) return;
    // On Nutrition, a count still to finish drives the strip; the first visit starts it.
    if (s === COUNT_STATE && armed === "held") {
      port.cancel(stripId);
      cur = live;
      port.writeStrip(cur);
      if (!started) run("held");
      return;
    }
    if (!jump) return tween(x.values);
    port.cancel(stripId);
    cur = x.values;
    port.writeStrip(cur);
  };
  const frame = () => {
    scrollId = 0;
    if (!held) return;
    const r = port.sectionRect();
    const vh = port.viewport();
    if (held !== "phone") return setState(stateAt(progressOf(r.top, r.height, vh)));
    // Within 1 px: a fragment landing leaves the section's top a fraction of a pixel below the screen's.
    port.pin(r.top < 1 && r.top + r.height > (port.pinHeight() || vh) - 1);
    setState(stateFromScroll(-r.top, port.step()));
  };
  const scroll = () => {
    if (!scrollId) scrollId = port.frame(frame);
  };
  const stop = () => {
    settle();
    port.cancel(stripId);
    port.cancel(scrollId);
    scrollId = 0;
    port.watchOwn(null);
    if (held) {
      port.listenScroll(false);
      port.trackLayout(null);
      port.showState(-1, null);
      if (held === "phone") port.pin(false);
    }
    held = null;
    st = -1;
  };
  const apply = () => {
    stop();
    held = port.held();
    if (held) {
      port.trackLayout(held);
      fresh = true;
      cur = values.totals;
      port.writeStrip(cur);
      if (!started && port.sectionRect().top > port.viewport()) arm("held");
      else port.counting("held", false);
      port.listenScroll(true);
      // Measuring the layout may have asked for a frame already: this one replaces it.
      port.cancel(scrollId);
      frame();
    } else if (!started && !port.reducedMotion() && port.ownTop() > port.viewport()) {
      // Not held: no scroll listener, only the Nutrition slip's count as it comes into view.
      arm("stacked");
      port.watchOwn(() => {
        port.watchOwn(null);
        run("stacked");
      });
    }
  };
  return { apply, scroll, stop };
}
