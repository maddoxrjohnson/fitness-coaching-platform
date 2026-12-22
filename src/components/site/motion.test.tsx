import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { exampleTicket } from "@/lib/site/example-ticket";
import {
  COUNT_STATE,
  HELD_MEDIA,
  MOTION_GATE,
  PHONE_MEDIA,
  SV_TALL,
  countFrame,
  ease,
  fmt,
  freezeSv,
  headerStep,
  progressOf,
  revealOnce,
  stateAt,
  stateFromScroll,
  stripTargets,
  svAdopt,
  timeMs,
  tweenAt,
} from "./motion";
import TapeStrip from "./TapeStrip";
import Words from "./Words";

const text = (html: string) => html.replace(/<[^>]+>/g, "");

/** globals.css with its own files (src/app/styles) in place of their imports, in order. */
const stylesheet = () => {
  const app = join(process.cwd(), "src/app");
  return readFileSync(join(app, "globals.css"), "utf8").replace(/@import "\.\/(styles\/[\w-]+\.css)";/g, (_, file: string) => readFileSync(join(app, file), "utf8"));
};

describe("the head script", () => {
  const run = (reduced: boolean, win: object = {}, svh: number | null = null) => {
    const cls = new Set<string>();
    const vars = new Map<string, string>();
    const on: Record<string, () => void> = {};
    let timer: () => void = () => {};
    let delay = 0;
    const probes: { style: { cssText: string }; parent: unknown; removed: boolean }[] = [];
    const html = {
      clientWidth: 375,
      classList: { add: (c: string) => cls.add(c), remove: (c: string) => cls.delete(c) },
      style: { setProperty: (k: string, v: string) => vars.set(k, v) },
      appendChild: (el: { parent: unknown }) => (el.parent = html),
    };
    const document = {
      documentElement: html,
      createElement: () => {
        const probe = {
          style: { cssText: "" },
          parent: null as unknown,
          removed: false,
          getBoundingClientRect: () => ({ height: svh ?? 0 }),
          remove: () => (probe.removed = true),
        };
        probes.push(probe);
        return probe;
      },
    };
    const CSS = { supports: (q: string) => svh !== null && q === "height: 100svh" };
    const addEventListener = (type: string, cb: () => void) => (on[type] = cb);
    const matchMedia = () => ({ matches: reduced });
    const setTimeout = (cb: () => void, ms: number) => ((timer = cb), (delay = ms));
    const gate = new Function("document", "addEventListener", "matchMedia", "setTimeout", "window", "CSS", MOTION_GATE);
    gate(document, addEventListener, matchMedia, setTimeout, win, CSS);
    return { cls, vars, probes, html, load: () => on.load?.(), timer: () => timer(), delay: () => delay };
  };

  it("jumps to a link's target until the page has loaded (ld), then scrolls smoothly again", () => {
    for (const reduced of [false, true]) {
      const g = run(reduced);
      expect(g.cls.has("ld")).toBe(true);
      g.load();
      expect(g.cls.has("ld")).toBe(false);
    }
    const css = stylesheet();
    expect(css).toContain("html.ld {\n  scroll-behavior: auto;\n}");
  });

  it("sets m only without reduced motion, and takes it off if no motion code starts in 3 s", () => {
    expect(run(true).cls.has("m")).toBe(false);
    const g = run(false);
    expect(g.cls.has("m")).toBe(true);
    expect(g.delay()).toBe(3000);
    g.timer();
    expect(g.cls.has("m")).toBe(false);
    const started = run(false, { M777: 1 });
    started.timer();
    expect(started.cls.has("m")).toBe(true);
  });

  it("measures a true 100svh on <html> before first paint: --sv, and sv-tall from 600 px", () => {
    const tall = run(false, {}, 667);
    expect(tall.vars.get("--sv")).toBe("6.67px");
    expect(tall.cls.has("sv-tall")).toBe(true);
    expect(tall.probes).toHaveLength(1);
    expect(tall.probes[0].parent).toBe(tall.html);
    expect(tall.probes[0].style.cssText).toContain("height:100svh");
    expect(tall.probes[0].style.cssText).not.toContain("--sv");
    expect(tall.probes[0].removed).toBe(true);
    const win: { SV777?: object } = {};
    run(false, win, 667);
    expect(win.SV777).toEqual({ width: 375, height: 667 });
    expect(SV_TALL).toBe(600);
    expect(run(true, {}, 600).cls.has("sv-tall")).toBe(true);
    const short = run(false, {}, 590);
    expect(short.vars.get("--sv")).toBe("5.9px");
    expect(short.cls.has("sv-tall")).toBe(false);
    expect(short.cls.has("m")).toBe(true);
  });

  it("sets neither without svh, nor from a probe that measures nothing, and still gates motion", () => {
    for (const svh of [null, 0]) {
      const win: { SV777?: object } = {};
      const g = run(false, win, svh);
      expect(win.SV777).toBeUndefined();
      expect(g.vars.size).toBe(0);
      expect(g.cls.has("sv-tall")).toBe(false);
      expect([...g.cls].sort()).toEqual(["ld", "m"]);
    }
    expect(run(false).probes).toHaveLength(0);
  });

  it("survives a measurement that throws", () => {
    const gate = new Function("document", "addEventListener", "matchMedia", "setTimeout", "window", "CSS", MOTION_GATE);
    const cls = new Set<string>();
    const document = {
      documentElement: { classList: { add: (c: string) => cls.add(c), remove: () => {} } },
      createElement: () => {
        throw new Error("no");
      },
    };
    const supports = () => true;
    expect(() => gate(document, () => {}, () => ({ matches: false }), () => {}, {}, { supports })).not.toThrow();
    expect([...cls].sort()).toEqual(["ld", "m"]);
  });
});

describe("the header's hide decision", () => {
  it("hides on the way down only below 140 px, and only past 4 px of movement", () => {
    expect(headerStep(0, 100, false)).toEqual({ lastY: 100, hidden: false });
    expect(headerStep(200, 204, false)).toEqual({ lastY: 200, hidden: false });
    expect(headerStep(200, 205, false)).toEqual({ lastY: 205, hidden: true });
    expect(headerStep(138, 160, false)).toEqual({ lastY: 160, hidden: true });
  });

  it("returns on the way up, and ignores a jitter of 4 px or less", () => {
    expect(headerStep(800, 790, true)).toEqual({ lastY: 790, hidden: false });
    expect(headerStep(800, 797, true)).toEqual({ lastY: 800, hidden: true });
  });
});

describe("headline words", () => {
  it("keep the heading's text exactly as written, each word in a mask with its index", () => {
    const h = renderToStaticMarkup(
      <h1>
        <Words text="Hit your numbers." />
      </h1>,
    );
    expect(text(h)).toBe("Hit your numbers.");
    expect(h).toContain('<span class="w"><span class="wi" style="--i:0">Hit</span></span> ');
    expect(h).toContain('<span class="wi" style="--i:2">numbers.</span>');
  });
});

describe("the tape", () => {
  it("keeps the strip hidden from screen readers and gives its stop button a name", () => {
    const h = renderToStaticMarkup(
      <TapeStrip>
        <span>Chicken breast 180 g</span>
      </TapeStrip>,
    );
    expect(h).toContain('<div class="tape" aria-hidden="true"><span>Chicken breast 180 g</span></div>');
    expect(h).toMatch(/<button type="button" class="tape-btn">Pause<span class="sr-only"> the moving strip<\/span><\/button>/);
    expect(h.indexOf("<button")).toBeGreaterThan(h.indexOf("</div>"));
  });

  it("shows the stop button only with keyboard focus, and lets taps through to the strip", () => {
    const css = stylesheet();
    expect(/\n\.tape-btn \{[^}]*\}/.exec(css)?.[0]).toMatch(/opacity: 0;\s+pointer-events: none;/);
    expect(/\n\.tape-btn:focus-visible \{[^}]*\}/.exec(css)?.[0]).toContain("opacity: 1;");
  });
});

describe("revealOnce: nothing is hidden unless this code can show it again", () => {
  type Cb = (entries: { isIntersecting: boolean; target: Element }[]) => void;
  let fire: Cb = () => {};
  const observed = new Set<Element>();
  const stubEl = (top: number) => {
    const cls = new Set<string>();
    return {
      getBoundingClientRect: () => ({ top }),
      classList: {
        add: (c: string) => cls.add(c),
        remove: (c: string) => cls.delete(c),
        contains: (c: string) => cls.has(c),
        replace: (a: string, b: string) => (cls.delete(a) ? (cls.add(b), true) : false),
      },
    } as unknown as Element;
  };
  const setUp = () => {
    vi.stubGlobal("window", { innerHeight: 800 });
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(cb: Cb) {
          fire = cb;
        }
        observe(el: Element) {
          observed.add(el);
        }
        unobserve(el: Element) {
          observed.delete(el);
        }
        disconnect() {
          observed.clear();
        }
      },
    );
  };
  afterEach(() => {
    vi.unstubAllGlobals();
    observed.clear();
  });

  it("leaves blocks on or above the screen alone", () => {
    setUp();
    const on = stubEl(300);
    const above = stubEl(-500);
    revealOnce([on, above]);
    expect(on.classList.contains("pre")).toBe(false);
    expect(above.classList.contains("pre")).toBe(false);
    expect(observed.size).toBe(0);
  });

  it("hides blocks below the screen, and shows each once it arrives", () => {
    setUp();
    const a = stubEl(1200);
    const b = stubEl(1600);
    revealOnce([a, b]);
    expect(a.classList.contains("pre")).toBe(true);
    expect(b.classList.contains("pre")).toBe(true);
    fire([{ isIntersecting: true, target: a }]);
    expect(a.classList.contains("pre")).toBe(false);
    expect(a.classList.contains("in")).toBe(true);
    expect(observed.has(a)).toBe(false);
    expect(b.classList.contains("pre")).toBe(true);
  });

  it("cleanup shows everything still hidden", () => {
    setUp();
    const a = stubEl(1200);
    const stop = revealOnce([a]);
    stop();
    expect(a.classList.contains("pre")).toBe(false);
    expect(observed.size).toBe(0);
  });
});

describe("the frozen small viewport (--sv)", () => {
  it("adopts a new height on the first run, a width change, a fine pointer, a drop or a 30% growth; never a smaller touch-screen grow", () => {
    const last = { width: 390, height: 664 };
    expect(svAdopt(null, 390, 664, false)).toBe(true);
    expect(svAdopt(last, 844, 340, false)).toBe(true);
    expect(svAdopt(last, 390, 760, false)).toBe(false);
    expect(svAdopt(last, 390, 664.5, false)).toBe(false);
    expect(svAdopt(last, 390, 663.5, false)).toBe(false);
    expect(svAdopt(last, 390, 600, false)).toBe(true);
    expect(svAdopt(last, 390, 860, false)).toBe(false);
    expect(svAdopt(last, 390, 880, false)).toBe(true);
    expect(svAdopt(last, 390, 760, true)).toBe(true);
    expect(svAdopt(last, 390, 664, true)).toBe(false);
  });

  /** `head`: what the head script left on <html> (--sv in px, and sv-tall); `win`: what a previous run kept on window. */
  const setUp = (svh: boolean, heights: number[], fine = false, head?: { sv: string; tall: boolean }, win: object = {}) => {
    const pointer = { matches: fine };
    const vars = new Map<string, string>(head ? [["--sv", head.sv]] : []);
    const cls = new Set<string>(head?.tall ? ["sv-tall"] : []);
    const on = new Map<string, () => void>();
    const events: string[] = [];
    const probes: { style: { cssText: string }; removed: boolean }[] = [];
    const root = {
      clientWidth: 390,
      style: {
        setProperty: (k: string, v: string) => vars.set(k, v),
        getPropertyValue: (k: string) => vars.get(k) ?? "",
        removeProperty: (k: string) => vars.delete(k),
      },
      classList: {
        contains: (c: string) => cls.has(c),
        toggle: (c: string, on: boolean) => (on ? cls.add(c) : cls.delete(c), on),
      },
    };
    const w = Object.assign(win, {
      matchMedia: (q: string) => (q === "(pointer: fine)" ? pointer : { matches: false }),
      addEventListener: (t: string, cb: () => void) => on.set(t, cb),
      removeEventListener: (t: string, cb: () => void) => on.get(t) === cb && on.delete(t),
      dispatchEvent: (e: Event) => events.push(e.type),
    });
    vi.stubGlobal("window", w);
    vi.stubGlobal("CSS", { supports: (q: string) => svh && q === "height: 100svh" });
    vi.stubGlobal("document", {
      documentElement: root,
      body: { appendChild: () => {} },
      createElement: () => {
        const h = heights.shift() ?? 0;
        const probe = { style: { cssText: "" }, removed: false, getBoundingClientRect: () => ({ height: h }), remove: () => (probe.removed = true) };
        probes.push(probe);
        return probe;
      },
    });
    return { vars, cls, on, events, probes, root, pointer, win: w as { SV777?: { width: number; height: number } } };
  };
  afterEach(() => vi.unstubAllGlobals());

  it("sets --sv to one svh in px from a true 100svh, and removes its probe", () => {
    const { vars, probes } = setUp(true, [844]);
    freezeSv();
    expect(vars.get("--sv")).toBe("8.44px");
    expect(probes).toHaveLength(1);
    expect(probes[0].style.cssText).toContain("height:100svh");
    expect(probes[0].style.cssText).not.toContain("--sv");
    expect(probes[0].removed).toBe(true);
  });

  it("on a touch screen keeps --sv when the page grows, lowers it when it shrinks, and takes a new width", () => {
    const { vars, on, root } = setUp(true, [664, 760, 600, 340]);
    freezeSv();
    on.get("resize")!();
    expect(vars.get("--sv")).toBe("6.64px");
    on.get("resize")!();
    expect(vars.get("--sv")).toBe("6px");
    root.clientWidth = 844;
    on.get("resize")!();
    expect(vars.get("--sv")).toBe("3.4px");
  });

  it("with a fine pointer follows every height, read on each resize", () => {
    const { vars, on, pointer } = setUp(true, [664, 760, 800], true);
    freezeSv();
    on.get("resize")!();
    expect(vars.get("--sv")).toBe("7.6px");
    pointer.matches = false;
    on.get("resize")!();
    expect(vars.get("--sv")).toBe("7.6px");
  });

  it("on a touch screen takes a growth of more than 30% (a split screen back to full)", () => {
    const { vars, on } = setUp(true, [340, 664]);
    freezeSv();
    on.get("resize")!();
    expect(vars.get("--sv")).toBe("6.64px");
  });

  it("ignores a probe that measures nothing, first or later", () => {
    const { vars } = setUp(true, [0]);
    freezeSv();
    expect(vars.has("--sv")).toBe(false);
    const later = setUp(true, [664, 0, 600]);
    freezeSv();
    later.on.get("resize")!();
    expect(later.vars.get("--sv")).toBe("6.64px");
    later.on.get("resize")!();
    expect(later.vars.get("--sv")).toBe("6px");
  });

  it("cleanup stops listening and keeps --sv and sv-tall, which the head script set first", () => {
    const { vars, cls, on } = setUp(true, [844]);
    const stop = freezeSv();
    stop();
    expect(on.has("resize")).toBe(false);
    expect(vars.get("--sv")).toBe("8.44px");
    expect(cls.has("sv-tall")).toBe(true);
  });

  it("starts from the head script's height, so a taller frame by hydration is not taken", () => {
    const { vars, cls, on, events } = setUp(true, [667, 590], false, { sv: "5.9px", tall: false });
    freezeSv();
    expect(vars.get("--sv")).toBe("5.9px");
    expect(cls.has("sv-tall")).toBe(false);
    on.get("resize")!();
    expect(vars.get("--sv")).toBe("5.9px");
    expect(events).toEqual([]);
  });

  it("starts from the width the head script measured at (SV777), so a turn before hydration is taken", () => {
    const head = { SV777: { width: 844, height: 340 } };
    const { vars, cls, events, win } = setUp(true, [667], false, { sv: "3.4px", tall: false }, head);
    freezeSv();
    expect(vars.get("--sv")).toBe("6.67px");
    expect(cls.has("sv-tall")).toBe(true);
    expect(events).toEqual(["svtall"]);
    expect(win.SV777).toEqual({ width: 390, height: 667 });
  });

  it("back from another page after the screen turned, decides sv-tall again, either way", () => {
    // Mounted with only the head's --sv (no SV777), left, turned elsewhere, mounted again.
    const portrait = setUp(true, [667, 340], false, { sv: "6.67px", tall: true });
    freezeSv()();
    expect(portrait.win.SV777).toEqual({ width: 390, height: 667 });
    portrait.root.clientWidth = 844;
    freezeSv();
    expect(portrait.vars.get("--sv")).toBe("3.4px");
    expect(portrait.cls.has("sv-tall")).toBe(false);
    expect(portrait.events).toEqual(["svtall"]);
    const landscape = setUp(true, [340, 667], false, { sv: "3.4px", tall: false }, { SV777: { width: 390, height: 340 } });
    freezeSv()();
    landscape.root.clientWidth = 400;
    freezeSv();
    expect(landscape.cls.has("sv-tall")).toBe(true);
    expect(landscape.events).toEqual(["svtall"]);
    // Unturned, the kept value stands: a taller frame on return is not taken.
    const same = setUp(true, [667, 700], false, { sv: "6.67px", tall: true });
    freezeSv()();
    freezeSv();
    expect(same.vars.get("--sv")).toBe("6.67px");
    expect(same.events).toEqual([]);
  });

  it("on a touch screen never flips sv-tall on a height alone, even when --sv takes it", () => {
    // Bars shown at load (590), hidden (667), a drop (560), a >30% growth (800): --sv follows svAdopt, the layout stays.
    const short = setUp(true, [590, 667, 560, 800], false, { sv: "5.9px", tall: false });
    freezeSv();
    for (let i = 0; i < 3; i++) short.on.get("resize")!();
    expect(short.vars.get("--sv")).toBe("8px");
    expect(short.cls.has("sv-tall")).toBe(false);
    const tall = setUp(true, [667, 560], false, { sv: "6.67px", tall: true });
    freezeSv();
    tall.on.get("resize")!();
    expect(tall.vars.get("--sv")).toBe("5.6px");
    expect(tall.cls.has("sv-tall")).toBe(true);
    expect([...short.events, ...tall.events]).toEqual([]);
  });

  it("decides sv-tall again on a new width, and announces only a flip", () => {
    const { cls, on, events, root } = setUp(true, [667, 340, 667, 700], false, { sv: "6.67px", tall: true });
    freezeSv();
    expect(events).toEqual([]);
    root.clientWidth = 844;
    on.get("resize")!();
    expect(cls.has("sv-tall")).toBe(false);
    expect(events).toEqual(["svtall"]);
    root.clientWidth = 390;
    on.get("resize")!();
    expect(cls.has("sv-tall")).toBe(true);
    expect(events).toEqual(["svtall", "svtall"]);
    root.clientWidth = 400;
    on.get("resize")!();
    expect(cls.has("sv-tall")).toBe(true);
    expect(events).toEqual(["svtall", "svtall"]);
  });

  it("with a fine pointer decides sv-tall again on every height", () => {
    const { cls, on, events } = setUp(true, [700, 590, 590, 620], true, { sv: "7px", tall: true });
    freezeSv();
    on.get("resize")!();
    expect(cls.has("sv-tall")).toBe(false);
    on.get("resize")!();
    on.get("resize")!();
    expect(cls.has("sv-tall")).toBe(true);
    expect(events).toEqual(["svtall", "svtall"]);
  });

  it("without a head value, decides sv-tall on its first measure", () => {
    const { cls, events } = setUp(true, [667]);
    freezeSv();
    expect(cls.has("sv-tall")).toBe(true);
    expect(events).toEqual(["svtall"]);
  });

  it("does nothing without svh", () => {
    const { vars, cls, on, probes } = setUp(false, [844]);
    freezeSv()();
    expect(vars.size + cls.size + on.size + probes.length).toBe(0);
  });

  it("sizes the first screen and the phone hold in --sv, falling back to svh, with no bare svh height", () => {
    const css = stylesheet();
    const rule = (sel: string, from = 0) => {
      const at = css.indexOf(`${sel} {`, from);
      expect(at).toBeGreaterThan(-1);
      return css.slice(at, css.indexOf("}", at));
    };
    expect(rule(".hero-cin")).toContain("min-height: min(86 * var(--sv, 1svh), 840px);");
    expect(rule(".hero-cin", css.indexOf("@media (max-width: 900px) {\n  .hero-cin {"))).toContain(
      "min-height: clamp(240px, 100 * var(--sv, 1svh) - 108px, 760px);",
    );
    const phone = css.indexOf("@supports (height: 100svh) {\n    @media (max-width: 999.98px) {");
    expect(phone).toBeGreaterThan(-1);
    expect(rule(".m.sv-tall .story", phone)).toContain("height: calc((100 + 4 * 75) * var(--sv, 1svh));");
    expect(rule(".m.sv-tall .ph-len", phone)).toContain("height: calc(75 * var(--sv, 1svh));");
    expect(rule(".m.sv-tall .pin", phone)).toContain("height: calc(100 * var(--sv, 1svh));");
    // Outside comments, svh appears only as the fallback, the @supports test, the hosted demo's body (which holds the
    // sign-in and dashboard pages below its notice), and those two pages.
    const bare = css.replace(/\/\*[\s\S]*?\*\//g, "").replaceAll("var(--sv, 1svh)", "").match(/[^\n]*\d+svh[^\n]*/g) ?? [];
    expect(bare.map((l) => l.trim())).toEqual([
      "min-height: 100svh;",
      "@supports (height: 100svh) {",
      "min-height: 100svh;",
      "min-height: 100svh;",
    ]);
  });
});

describe("the held method", () => {
  it("holds only on large screens with motion, on the same condition as the held CSS", () => {
    expect(HELD_MEDIA).toBe("screen and (prefers-reduced-motion: no-preference) and (min-width: 1000px) and (min-height: 700px)");
    const css = stylesheet();
    const at = css.indexOf("@media (min-width: 1000px) and (min-height: 700px) {\n    .m .story {");
    expect(at).toBeGreaterThan(css.lastIndexOf("@media screen and (prefers-reduced-motion: no-preference) {", at));
    expect(css.lastIndexOf("@media screen and (prefers-reduced-motion: no-preference) {", at)).toBeGreaterThan(-1);
    // No script-added class decides the layout.
    expect(css).not.toMatch(/\.held\b/);
    // The stamp shows on the step whose slip carries the count.
    expect(css).toContain(`.m .obj.counted[data-s="${COUNT_STATE}"] .stamp {`);
  });

  it("holds on phones with motion and svh whose frozen height is tall (sv-tall), on the same condition as the CSS", () => {
    expect(PHONE_MEDIA).toBe("screen and (prefers-reduced-motion: no-preference) and (max-width: 999.98px)");
    const css = stylesheet();
    const at = css.indexOf("@supports (height: 100svh) {\n    @media (max-width: 999.98px) {\n      .m.sv-tall .story {");
    expect(at).toBeGreaterThan(-1);
    const block = css.slice(at, css.indexOf("\n    }\n  }\n", at));
    expect(block).not.toContain("min-height: 600px");
    // The phone slip's drawing size agrees between the CSS (size and centring) and HeldStory's scale.
    const pin = block.slice(block.indexOf(".m.sv-tall .pap-pin {"));
    const size = /width: (\d+)px;\s+height: (\d+)px;\s+margin: -(\d+)px 0 0 -(\d+)px;/.exec(pin);
    expect(size).not.toBeNull();
    const [w, h, mt, ml] = size!.slice(1).map(Number);
    expect([mt, ml]).toEqual([h / 2, w / 2]);
    const held = readFileSync(join(process.cwd(), "src/components/site/HeldStory.tsx"), "utf8");
    expect(held).toContain(`(h - 16) / ${h}, (w - 12) / ${w})`);
    // Filling its row (8 px spare below it, then the row of step names' top margin), each turned slip, its 7 px paper
    // teeth included, ends above the names.
    const room = 8 + Number(/\.bw-row \{[^}]*?margin: (\d+)px/.exec(block)?.[1]);
    const turns = [...block.matchAll(/\.obj\[data-s="\d"\] \.pap-pin \{\s+transform: rotate\((-?[\d.]+)deg\)(?: translateY\((-?\d+)px\))?(?: scale\(([\d.]+)\))?;/g)];
    expect(turns).toHaveLength(4);
    for (const [rule, deg, y = "0", scale = "1"] of turns) {
      const a = (Math.abs(Number(deg)) * Math.PI) / 180;
      const bottom = (Number(y) + Number(scale) * (h / 2 + 7)) * Math.cos(a) + Number(scale) * (w / 2) * Math.sin(a);
      expect(bottom, rule).toBeLessThan(h / 2 + room);
    }
    // Inside the motion block: from its opening brace, the braces first balance after the phone block.
    const open = css.lastIndexOf("@media screen and (prefers-reduced-motion: no-preference) {", at);
    expect(open).toBeGreaterThan(-1);
    let depth = 0;
    let end = -1;
    for (let i = css.indexOf("{", open); i < css.length && end < 0; i++) {
      if (css[i] === "{") depth++;
      else if (css[i] === "}" && --depth === 0) end = i;
    }
    expect(end).toBeGreaterThan(at);
    expect(css).toContain("height: calc((100 + 4 * 75) * var(--sv, 1svh));");
    // Every selector in the phone hold carries sv-tall: no rule of it applies on a short frozen height.
    const selectors = block.split("\n").filter((l) => /^\s+\.m[.\s]/.test(l));
    expect(selectors.length).toBeGreaterThan(30);
    expect(selectors.filter((l) => !l.trim().startsWith(".m.sv-tall "))).toEqual([]);
  });

  it("steps through the four chapters on phones a whole step at a time, clamped, and stays put with no step", () => {
    expect([-50, 0, 632, 633, 1266, 1899, 9999].map((px) => stateFromScroll(px, 633))).toEqual([0, 0, 0, 1, 2, 3, 3]);
    expect(stateFromScroll(2000, 0)).toBe(0);
  });

  it("reads progress as the distance past the top over the section's height less one screen, clamped", () => {
    // a section of 100vh + 3 * 66vh on a 900 px screen
    const h = 900 + 3 * 594;
    expect(progressOf(300, h, 900)).toBe(0);
    expect(progressOf(0, h, 900)).toBe(0);
    expect(progressOf(-891, h, 900)).toBeCloseTo(0.5, 9);
    expect(progressOf(-1782, h, 900)).toBe(1);
    expect(progressOf(-5000, h, 900)).toBe(1);
    expect(progressOf(-10, 800, 900)).toBe(0);
  });

  it("steps between the four chapters at 0.25, 0.5 and 0.75, in both directions", () => {
    expect([0, 0.249, 0.25, 0.499, 0.5, 0.749, 0.75, 1].map(stateAt)).toEqual([0, 0, 1, 1, 2, 2, 3, 3]);
  });

  it("reads the time tokens in ms, as written or as the CSS minifier writes them", () => {
    expect(timeMs("900ms", 1)).toBe(900);
    expect(timeMs(" .9s", 1)).toBe(900);
    expect(timeMs("1.1s", 1)).toBe(1100);
    expect(timeMs("", 700)).toBe(700);
  });

  it("eases out cubic and prints rounded numbers with thousands commas", () => {
    expect(ease(0)).toBe(0);
    expect(ease(1)).toBe(1);
    expect(ease(0.5)).toBe(0.875);
    expect(fmt(2670)).toBe("2,670");
    expect(fmt(629.64)).toBe("630");
    expect(fmt(0.4)).toBe("0");
  });

  it("hides the strip on Sign up and Training, and moves it to the meal on Nutrition and the meal after the changes on Adjust", () => {
    const { values: v, totals, after } = exampleTicket();
    const s = stripTargets(v);
    expect(s.map((x) => x?.label ?? null)).toEqual([null, "Meal 2 total", null, "Meal 2 after the changes"]);
    const printed = (q: readonly number[]) => q.map(fmt);
    expect(printed(s[1]!.values)).toEqual([totals.protein, totals.carbs, totals.fat, totals.calories]);
    expect(printed(s[1]!.values)).toEqual(["62", "88", "17", "753"]);
    expect(printed(s[3]!.values)).toEqual([after.protein, after.carbs, after.fat, after.calories]);
    expect(printed(s[3]!.values)).toEqual(["59", "59", "12", "582"]);
  });

  it("tweens the strip with the ease and lands exactly on the new numbers", () => {
    const from = [63, 88, 17, 761] as const;
    const to = [210, 300, 70, 2670] as const;
    expect(tweenAt(from, to, 0)).toEqual([63, 88, 17, 761]);
    expect(tweenAt(from, to, 0.5)[0]).toBeCloseTo(63 + 147 * 0.875, 9);
    expect(tweenAt(from, to, 1)).toBe(to);
    expect(tweenAt(from, to, 3)).toBe(to);
  });
});

describe("the meal count", () => {
  const { values: v, rows, totals } = exampleTicket();
  const at = (t: number) => countFrame(t, v.rows, v.totals, 600, 1100);

  it("starts every number at 0 with no row counting yet", () => {
    const f = at(0);
    expect(f.progress).toEqual([0, 0, 0, 0]);
    expect(f.totals).toEqual([0, 0, 0, 0]);
    expect(f.done).toBe(false);
  });

  it("starts a row every 600 ms, each over 1100 ms, ease-out cubic", () => {
    const f = at(1000);
    expect(f.progress[0]).toBeCloseTo(1000 / 1100, 9);
    expect(f.progress[1]).toBeCloseTo(400 / 1100, 9);
    expect(f.progress[2]).toBe(0);
    expect(f.progress[3]).toBe(0);
    expect(f.values[0][0]).toBeCloseTo(v.rows[0][0] * ease(1000 / 1100), 9);
    expect(at(3 * 600 + 1100 - 1).done).toBe(false);
    expect(at(3 * 600 + 1100).done).toBe(true);
  });

  it("never counts down, and the totals are always the sum of the rows so far", () => {
    let last = [0, 0, 0, 0];
    for (let t = 0; t <= 3000; t += 25) {
      const f = at(t);
      f.totals.forEach((n, k) => expect(n).toBeGreaterThanOrEqual(last[k]));
      if (!f.done) for (let k = 0; k < 4; k++) expect(f.totals[k]).toBeCloseTo(f.values.reduce((a, r) => a + r[k], 0), 9);
      last = [...f.totals];
    }
  });

  it("ends on exactly the printed numbers", () => {
    const f = at(2900);
    expect(f.done).toBe(true);
    expect(f.totals.map(fmt)).toEqual([totals.protein, totals.carbs, totals.fat, totals.calories]);
    expect(f.values.map((r) => r.slice(0, 3).map(fmt))).toEqual(rows.map((r) => [r.protein, r.carbs, r.fat]));
    expect(at(Infinity).totals).toBe(v.totals);
  });
});
