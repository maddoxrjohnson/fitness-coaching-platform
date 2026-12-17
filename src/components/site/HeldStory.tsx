"use client";

import { type ReactNode, useEffect, useRef } from "react";
import { type Held, type MethodPort, type MethodValues, methodMotion } from "./held-method";
import { COUNT_STATE, type Quad, HELD_MEDIA, PHONE_MEDIA, fmt, motionOn, timeMs } from "./motion";

/** A slip's counting parts: its meal rows, each row's protein, carbs and fat, and its totals strip. */
type Parts = { root: HTMLElement; rows: HTMLElement[]; cells: HTMLElement[][]; strip: HTMLElement[] };

const parts = (root: HTMLElement, rowsIn: Element): Parts => {
  const rows = [...rowsIn.querySelectorAll<HTMLElement>(".o-rows tbody tr")];
  return {
    root,
    rows,
    cells: rows.map((r) => [...r.querySelectorAll<HTMLElement>(".pcf b")]),
    strip: [...root.querySelectorAll<HTMLElement>(".o-sv b")],
  };
};

const write = (els: HTMLElement[], v: Quad) => els.forEach((b, k) => (b.textContent = fmt(v[k])));

/** A CSS time token in ms (brand/tokens.css), so the count's timing has one source. */
const ms = (cs: CSSStyleDeclaration, name: string, fallback: number) => timeMs(cs.getPropertyValue(name), fallback);

/**
 * The method section (brand guide, "The held method"). Its markup is all server-rendered: the stacked chapters, each
 * with its own slip, and the held slip, which shows only while held. The held layout is CSS (html.m and HELD_MEDIA, or
 * PHONE_MEDIA with html.sv-tall where svh is supported), there from the first paint; on the same condition, checked live
 * (sv-tall's flips come as a `svtall` event; see freezeSv), this steps through the four chapters as the page scrolls,
 * and otherwise the Nutrition slip counts once as it comes into view. A count zeroes its numbers only if its slip is
 * still below the screen; anything already reached keeps its final numbers.
 */
export default function HeldStory({ values, children }: { values: MethodValues; children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const sec = ref.current;
    const obj = sec?.querySelector<HTMLElement>(".obj");
    // The Nutrition step's own slip, the one with the meal.
    const own = sec?.querySelectorAll<HTMLElement>(".bw > li .obj-s")[COUNT_STATE];
    const ar = sec?.querySelector<SVGSVGElement>(".bw-ar");
    const layers = obj ? [...obj.querySelectorAll<HTMLElement>(".pl")] : [];
    const stripBox = obj?.querySelector<HTMLElement>(".o-st");
    const stripLabel = obj?.querySelector<HTMLElement>(".o-sl");
    if (!sec || !obj || !own || !ar || !layers[COUNT_STATE] || !stripBox || !stripLabel || !motionOn()) return;
    const cs = getComputedStyle(sec);
    const timing = {
      stagger: ms(cs, "--stagger-count-row", 600),
      row: ms(cs, "--duration-count-row", 1100),
      totals: ms(cs, "--duration-totals", 700),
    };
    const lis = [...sec.querySelectorAll<HTMLElement>(".bw > li")];
    // Phones only: the row of step names, and the element sized 75svh (in --sv, frozen) that gives the step in px.
    const words = [...sec.querySelectorAll<HTMLElement>(".bw-row > li")];
    const len = sec.querySelector<HTMLElement>(".ph-len");
    const pin = sec.querySelector<HTMLElement>(".pin");
    const html = document.documentElement;
    const slips = { held: parts(obj, layers[COUNT_STATE]), stacked: parts(own, own) };
    const mq = matchMedia(HELD_MEDIA);
    const phone = matchMedia(PHONE_MEDIA);
    const svh = CSS.supports("height: 100svh");
    const reduce = matchMedia("(prefers-reduced-motion: reduce)");

    let st = -1;
    let mode: Held | null = null;
    let arrows: number[] = [];
    let step = 0;
    let pinH = 0;
    let printing = false;
    let io: IntersectionObserver | null = null;
    let ro: ResizeObserver | null = null;
    // Measured outside the scroll listener: on hold, and whenever the chapter list changes size.
    const measure = () => {
      arrows = lis.map((li) => li.offsetTop + (li.querySelector<HTMLElement>(".bw-w")?.offsetHeight ?? 0) / 2 - 12);
      if (st >= 0) ar.style.transform = `translateY(${arrows[st]}px)`;
    };
    // Phones: the step, the pinned height, and the slip's scale to fit its row (drawn at 340 x 500; --k defaults to 0.7
    // in the CSS); then the state and pin again, for the new sizes.
    const fit = () => {
      step = len?.offsetHeight ?? 0;
      pinH = pin?.offsetHeight ?? 0;
      const w = obj.clientWidth;
      const h = obj.clientHeight;
      if (h) obj.style.setProperty("--k", Math.min(1, (h - 16) / 500, (w - 12) / 340).toFixed(3));
      motion.scroll();
    };
    const onScroll = () => motion.scroll();

    const port: MethodPort = {
      held() {
        if (!html.classList.contains("m")) return null;
        if (mq.matches) return "desk";
        return phone.matches && svh && html.classList.contains("sv-tall") ? "phone" : null;
      },
      reducedMotion: () => reduce.matches,
      viewport: () => innerHeight,
      sectionRect: () => sec.getBoundingClientRect(),
      ownTop: () => own.getBoundingClientRect().top,
      trackLayout(held) {
        ro?.disconnect();
        ro = null;
        mode = held;
        if (held === "desk") {
          ro = new ResizeObserver(measure);
          ro.observe(lis[0].parentElement ?? sec);
          measure();
        } else if (held === "phone") {
          ro = new ResizeObserver(fit);
          ro.observe(obj);
          if (len) ro.observe(len);
          fit();
        }
      },
      step: () => step,
      pinHeight: () => pinH,
      pin: (on) => html.classList.toggle("ph-pin", on),
      listenScroll(on) {
        if (on) addEventListener("scroll", onScroll, { passive: true });
        else removeEventListener("scroll", onScroll);
      },
      watchOwn(onVisible) {
        io?.disconnect();
        io = null;
        if (!onVisible) return;
        io = new IntersectionObserver((es) => es[0]?.isIntersecting && onVisible(), { rootMargin: "0px 0px -35% 0px" });
        io.observe(own);
      },
      paint(target, f) {
        const p = slips[target];
        p.rows.forEach((tr, i) => {
          tr.classList.toggle("off", f.progress[i] <= 0);
          write(p.cells[i], f.values[i]);
        });
        if (target === "stacked") write(p.strip, f.totals);
      },
      counting(target, on) {
        if (target === "stacked") own.classList.toggle("cnt", on);
        else obj.classList.toggle("counted", !on);
      },
      showState(s, strip) {
        st = s;
        lis.forEach((li, i) => li.classList.toggle("on", i === s));
        words.forEach((w, i) => w.classList.toggle("on", i === s));
        if (s < 0) {
          ar.style.transform = "";
          return;
        }
        obj.dataset.s = String(s);
        layers.forEach((l, i) => l.classList.toggle("on", i === s));
        if (mode === "desk") ar.style.transform = `translateY(${arrows[s]}px)`;
        stripBox.classList.toggle("off", !strip);
        if (strip) stripLabel.textContent = strip.label;
      },
      writeStrip: (v: Quad) => write(slips.held.strip, v),
      frame: (cb) => requestAnimationFrame(cb),
      cancel: (id) => cancelAnimationFrame(id),
      now: () => performance.now(),
    };
    const motion = methodMotion(port, values, timing);

    // Printing switches the media queries (they are screen only): print the final numbers, and don't re-arm a count
    // for the print layout; afterwards, pick the behaviour up again.
    const apply = () => !printing && motion.apply();
    const beforePrint = () => {
      printing = true;
      motion.stop();
    };
    const afterPrint = () => {
      printing = false;
      motion.apply();
    };

    motion.apply();
    mq.addEventListener("change", apply);
    phone.addEventListener("change", apply);
    addEventListener("svtall", apply);
    reduce.addEventListener("change", apply);
    addEventListener("beforeprint", beforePrint);
    addEventListener("afterprint", afterPrint);
    return () => {
      mq.removeEventListener("change", apply);
      phone.removeEventListener("change", apply);
      removeEventListener("svtall", apply);
      reduce.removeEventListener("change", apply);
      removeEventListener("beforeprint", beforePrint);
      removeEventListener("afterprint", afterPrint);
      motion.stop();
    };
  }, [values]);
  return (
    <section ref={ref} className="story" id="how-it-works">
      <i className="ph-len" aria-hidden="true" />
      {children}
    </section>
  );
}
