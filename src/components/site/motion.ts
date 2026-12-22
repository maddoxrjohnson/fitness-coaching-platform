/**
 * The home page's motion (brand guide, "Motion"). The root layout's head script sets `html.m` before first paint when
 * reduced motion is off, and removes it after 3 s unless the motion code has started; this marks that start.
 */
export function motionOn(): boolean {
  const on = document.documentElement.classList.contains("m");
  if (on) (window as Window & { M777?: number }).M777 = 1;
  return on;
}

/** A true 100svh, never sized from --sv, so a new value never reads the old one (the head script and freezeSv). */
const SV_PROBE = "position:fixed;top:0;left:0;width:0;height:100svh;visibility:hidden;pointer-events:none";

/** The frozen 100svh, in px, from which the method holds on phones (`html.sv-tall`). */
export const SV_TALL = 600;

/**
 * The head script: `m` on `<html>` unless reduced motion is asked for, taken off again if no motion code starts. Also
 * `ld` until the page's load event, which turns smooth scrolling off (`base.css`): a fresh `/#pricing` then jumps
 * straight to its target, and the browser keeps it there while fonts and images land. A smooth landing aims once, so
 * on a slow phone the fonts arriving mid-scroll left the section ~50 px under the header.
 *
 * Where svh is supported it also measures 100svh before first paint (a probe on `<html>`; there is no body yet): `--sv`
 * is one svh of it in px, and `sv-tall` marks a height of at least `SV_TALL`, which decides whether the method holds on
 * phones (home-motion.css, HeldStory.tsx). The height and the width it was measured at go in `window.SV777`, where
 * freezeSv starts from. Any failure there leaves the CSS on its svh fallback.
 */
export const MOTION_GATE = `(function(){var d=document.documentElement;d.classList.add("ld");addEventListener("load",function(){d.classList.remove("ld")});if(!matchMedia("(prefers-reduced-motion: reduce)").matches){d.classList.add("m");setTimeout(function(){if(!window.M777)d.classList.remove("m")},3000)}try{if(CSS.supports("height: 100svh")){var p=document.createElement("div"),h;p.style.cssText="${SV_PROBE}";d.appendChild(p);h=p.getBoundingClientRect().height;p.remove();if(h>0){window.SV777={width:d.clientWidth,height:h};d.style.setProperty("--sv",h/100+"px");if(h>=${SV_TALL})d.classList.add("sv-tall")}}}catch(e){}})()`;

/**
 * Whether a newly measured 100svh (`height`, px) replaces the frozen one (`last`): on the first run, when the layout
 * width has changed (rotation, split view), on a fine pointer (a desktop window resized; no bars move mid-scroll
 * there), when the height has dropped by more than a pixel (svh means the smallest viewport, so a value frozen while
 * an in-app browser's bars were hidden, or a split screen that halves the height, comes down), and when it has grown
 * by more than 30% (a split screen back to full; an in-app browser's bars are well under that). Never a smaller growth
 * of the height alone on a touch screen: that is an in-app browser growing the page as its bars hide mid-scroll.
 */
export function svAdopt(last: { width: number; height: number } | null, width: number, height: number, fine: boolean) {
  if (!last || width !== last.width) return true;
  if (fine) return height !== last.height;
  return height < last.height - 1 || height > last.height * 1.3;
}

/**
 * Freezes `--sv` on `<html>` at one `svh` in px, so the heights sized from it (the first screen and the phone hold in
 * home.css and home-motion.css) keep still while the page scrolls. `svh` alone is not enough: an in-app browser such as
 * Instagram's resizes the whole page as its bars hide, `svh` changes with it, and with no scroll anchoring on iOS everything below
 * moves by several times the change, a snap back mid-flick. Starts from the value last set (`SV777`: the head script's,
 * MOTION_GATE, or this one's own), so a taller frame by the time this runs (bars hidden before the page's code loaded)
 * is taken only if svAdopt says so, and after a visit to another page its width tells whether the screen turned
 * meanwhile. `--sv` alone, if that is all there is, is taken at the current width.
 * Measured again on each resize and adopted per `svAdopt`. The width is the layout viewport's (`clientWidth`), which a
 * pinch-zoom doesn't change. A no-op without `svh`, where the CSS keeps its own fallback. Returns the cleanup.
 *
 * `sv-tall` (the phone hold, from `SV_TALL`) is decided again only on a new width (rotation, split view) or a fine
 * pointer (a desktop window resized), never on a height-only change on a touch screen, not even the drops and large
 * growths taken for `--sv`: a bar toggle in an in-app browser can then never flip the section between held and stacked
 * mid-scroll. The cost: a touch-screen split that only changes the height keeps its layout until the width changes. A
 * flip is announced as a `svtall` event on window, for HeldStory.
 */
export function freezeSv(): () => void {
  if (!CSS.supports("height: 100svh")) return () => {};
  const root = document.documentElement;
  const fine = window.matchMedia("(pointer: fine)");
  const win = window as Window & { SV777?: { width: number; height: number } };
  const head = parseFloat(root.style.getPropertyValue("--sv")) * 100;
  let last = win.SV777 ?? (head > 0 ? { width: root.clientWidth, height: head } : null);
  if (last) win.SV777 = last;
  const measure = () => {
    const probe = document.createElement("div");
    probe.style.cssText = SV_PROBE;
    document.body.appendChild(probe);
    const height = probe.getBoundingClientRect().height;
    probe.remove();
    const width = root.clientWidth;
    const relayout = !last || width !== last.width || fine.matches;
    if (height <= 0 || !svAdopt(last, width, height, fine.matches)) return;
    last = win.SV777 = { width, height };
    root.style.setProperty("--sv", `${height / 100}px`);
    const tall = height >= SV_TALL;
    if (!relayout || tall === root.classList.contains("sv-tall")) return;
    root.classList.toggle("sv-tall", tall);
    window.dispatchEvent(new Event("svtall"));
  };
  measure();
  window.addEventListener("resize", measure);
  // --sv and sv-tall stay: the head script set the first values on every page, and they are this page's layout.
  return () => window.removeEventListener("resize", measure);
}

/**
 * The header's next state on a scroll to `y`: it moves only once the page has moved more than 4 px from
 * `lastY`, then hides on the way down below 140 px and shows on the way up.
 */
export function headerStep(lastY: number, y: number, hidden: boolean): { lastY: number; hidden: boolean } {
  if (Math.abs(y - lastY) <= 4) return { lastY, hidden };
  return { lastY: y, hidden: y > lastY && y > 140 };
}

/**
 * Plays each element's reveal once, when it is 8% into the screen. Only elements still below the screen get the
 * hidden starting state (`pre`); anything already on or above the screen is left as it is, so nothing is ever hidden
 * without this code running. Returns the cleanup.
 */
export function revealOnce(els: Element[]): () => void {
  const below = els.filter((el) => el.getBoundingClientRect().top > window.innerHeight);
  if (!below.length) return () => {};
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        e.target.classList.replace("pre", "in");
        io.unobserve(e.target);
      }
    },
    { rootMargin: "0px 0px -8% 0px" },
  );
  for (const el of below) {
    el.classList.add("pre");
    io.observe(el);
  }
  return () => {
    io.disconnect();
    for (const el of below) el.classList.remove("pre");
  };
}

/* The held method, the meal count and the totals strip (brand guide, "The held method"). */

/** Protein, carbs, fat and calories, unrounded. */
export type Quad = readonly [number, number, number, number];

/**
 * Where the method holds, with `html.m`: large screens with motion, checked live. The same condition as the held CSS
 * in home-motion.css; smaller or shorter screens stack the chapters.
 */
export const HELD_MEDIA = "screen and (prefers-reduced-motion: no-preference) and (min-width: 1000px) and (min-height: 700px)";

/**
 * Where the method holds on phones, with `html.m`, `svh` support and `html.sv-tall` (brand guide, "Held on phones").
 * The same condition as the phone hold's CSS in home-motion.css. The height is the frozen one (`sv-tall`, at least
 * `SV_TALL`; see freezeSv), not the live viewport's, which an in-app browser's bars move across 600 px on a short phone;
 * phones shorter than that, and landscape phones, stack the chapters.
 */
export const PHONE_MEDIA = "screen and (prefers-reduced-motion: no-preference) and (max-width: 999.98px)";

/** Ease-out cubic, for the count and the totals strip. */
export const ease = (t: number) => 1 - (1 - t) ** 3;

/** A counter's text: rounded, with thousands commas (as the slips print them). */
export const fmt = (n: number) => Math.round(n).toLocaleString("en-US");

/** A CSS time token's value in ms ("900ms" or, once minified, ".9s"), or `fallback` if it does not parse. */
export function timeMs(value: string, fallback: number): number {
  const n = parseFloat(value);
  if (!Number.isFinite(n)) return fallback;
  return /[^m]s\s*$/.test(value) ? n * 1000 : n;
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

/** How far the held section has scrolled past the top, over its height less one screen, from 0 to 1. */
export function progressOf(top: number, height: number, viewport: number): number {
  const run = height - viewport;
  return run > 0 ? clamp01(-top / run) : 0;
}

/** The step on show at a progress: Sign up, Nutrition, Training, Adjust, switching at 0.25, 0.5 and 0.75 (stepped, not scrubbed). */
export const stateAt = (p: number) => (p < 0.25 ? 0 : p < 0.5 ? 1 : p < 0.75 ? 2 : 3);

/** The step on show on phones: whole steps of `step` px scrolled past the section's top, from 0 to 3. */
export function stateFromScroll(scrolled: number, step: number): number {
  return step > 0 ? Math.min(3, Math.max(0, Math.floor(scrolled / step))) : 0;
}

/** The step whose slip carries the meal, its count and the stamp: Nutrition. */
export const COUNT_STATE = 1;

/** The totals strip's label on each slip; Sign up (the form) and Training have none. */
export const STRIP_LABELS = [null, "Meal 2 total", null, "Meal 2 after the changes"] as const;

/** What the held slip's totals strip shows in each state, or null where it hides (Sign up and Training). */
export function stripTargets(v: { totals: Quad; after: Quad }): ({ label: string; values: Quad } | null)[] {
  const values = [null, v.totals, null, v.after];
  return STRIP_LABELS.map((label, i) => (label ? { label, values: values[i] as Quad } : null));
}

/** The strip `t` (0 to 1) of the way through its tween from `from` to `to`, landing exactly on `to`. */
export function tweenAt(from: Quad, to: Quad, t: number): Quad {
  if (t >= 1) return to;
  const e = ease(clamp01(t));
  return from.map((a, k) => a + (to[k] - a) * e) as unknown as Quad;
}

export type CountFrame = { progress: number[]; values: Quad[]; totals: Quad; done: boolean };

/**
 * The meal count `t` ms in: each row starts `stagger` ms after the one before and counts up over `duration`, ease-out
 * cubic, and the totals add up beneath them. Nothing ever counts down; once every row is in, the rows and totals are
 * exactly the final values.
 */
export function countFrame(t: number, rows: readonly Quad[], totals: Quad, stagger: number, duration: number): CountFrame {
  const acc = [0, 0, 0, 0];
  let done = true;
  const progress = rows.map((_, i) => {
    const l = clamp01((t - i * stagger) / duration);
    if (l < 1) done = false;
    return l;
  });
  const values = rows.map((r, i) => {
    if (progress[i] >= 1) return r;
    const e = ease(progress[i]);
    return r.map((v) => v * e) as unknown as Quad;
  });
  for (const v of values) for (let k = 0; k < 4; k++) acc[k] += v[k];
  return { progress, values, totals: done ? totals : (acc as unknown as Quad), done };
}
