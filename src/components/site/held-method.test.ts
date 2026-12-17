import { describe, expect, it } from "vitest";
import { exampleTicket } from "@/lib/site/example-ticket";
import { type Held, type MethodPort, type Target, methodMotion } from "./held-method";
import { type Quad, fmt } from "./motion";

const { values } = exampleTicket();
const timing = { stagger: 600, row: 1100, totals: 700 };
const printed = (v: readonly number[]) => v.map(fmt).join("/");

/** A page with no DOM: frames run when the test moves the clock, and every change the motion makes is recorded. */
function fakePage(o: { held: boolean; top: number; ownTop?: number; reduced?: boolean; mode?: Held; fitScrolls?: boolean }) {
  const page = {
    held: o.held,
    mode: o.mode ?? ("desk" as Held),
    // On phones: a section of 100svh + 4 * 75svh on an 844 px screen, in steps of 633 px.
    step: 633,
    pinH: 844,
    pinned: false,
    reduced: o.reduced ?? false,
    top: o.top,
    height: 900 + 3 * 594,
    ownTop: o.ownTop ?? o.top,
    vh: 900,
    time: 0,
    frames: new Map<number, (now: number) => void>(),
    nextId: 1,
    tracking: false,
    scrollListening: false,
    everListened: false,
    watching: null as (() => void) | null,
    counting: { held: false, stacked: false } as Record<Target, boolean>,
    rows: { held: "", stacked: "" } as Record<Target, string>,
    stackedStrip: "",
    liveTotals: "",
    strip: "",
    stripWrites: 0,
    state: -1,
    label: null as string | null,
  };
  const port: MethodPort = {
    held: () => (page.held ? page.mode : null),
    reducedMotion: () => page.reduced,
    viewport: () => page.vh,
    sectionRect: () => ({ top: page.top, height: page.height }),
    ownTop: () => page.ownTop,
    trackLayout: (h) => {
      page.tracking = h !== null;
      // As HeldStory's fit(): measuring the layout asks for a scroll frame.
      if (h && o.fitScrolls) motion.scroll();
    },
    step: () => page.step,
    pinHeight: () => page.pinH,
    pin: (on) => (page.pinned = on),
    listenScroll: (on) => {
      page.scrollListening = on;
      if (on) page.everListened = true;
    },
    watchOwn: (cb) => (page.watching = cb),
    paint: (t, f) => {
      page.rows[t] = f.values.map((r) => printed(r.slice(0, 3))).join(" | ");
      if (t === "stacked") page.stackedStrip = printed(f.totals);
      else page.liveTotals = printed(f.totals);
    },
    counting: (t, on) => (page.counting[t] = on),
    showState: (s, strip) => {
      page.state = s;
      page.label = strip?.label ?? null;
    },
    writeStrip: (v: Quad) => {
      page.strip = printed(v);
      page.stripWrites++;
    },
    frame: (cb) => {
      const id = page.nextId++;
      page.frames.set(id, cb);
      return id;
    },
    cancel: (id) => page.frames.delete(id),
    now: () => page.time,
  };
  /** Moves the clock in 16 ms frames. */
  const advance = (ms: number) => {
    const end = page.time + ms;
    while (page.time < end) {
      page.time = Math.min(end, page.time + 16);
      const due = [...page.frames.values()];
      page.frames.clear();
      for (const cb of due) cb(page.time);
    }
  };
  if (page.mode === "phone") {
    page.vh = 844;
    page.height = 844 + 4 * 633;
  }
  const motion = methodMotion(port, values, timing);
  /** Scrolls to a progress through the held section, then lets the frame run. */
  const scrollTo = (p: number) => {
    page.top = -p * (page.height - page.vh);
    motion.scroll();
    advance(16);
  };
  return { page, motion, advance, scrollTo };
}

const FINAL_ROWS = "56/0/6 | 7/71/1 | 0/0/10 | 1/17/0";
const ZERO_ROWS = "0/0/0 | 0/0/0 | 0/0/0 | 0/0/0";

describe("the held method's count", () => {
  it("zeroes the numbers only while the section is still below the screen", () => {
    const below = fakePage({ held: true, top: 1200 });
    below.motion.apply();
    expect(below.page.rows.held).toBe(ZERO_ROWS);
    expect(below.page.liveTotals).toBe("0/0/0/0");
    // The strip is hidden on Sign up, so it keeps the final numbers it was served with.
    expect(below.page.strip).toBe("63/88/17/761");
    expect(below.page.counting.held).toBe(true);

    const reached = fakePage({ held: true, top: 400 });
    reached.motion.apply();
    expect(reached.page.rows.held).toBe("");
    expect(reached.page.strip).toBe("63/88/17/761");
    expect(reached.page.counting.held).toBe(false);
  });

  it("waits on Sign up, wherever the section's top is", () => {
    const { page, motion, advance, scrollTo } = fakePage({ held: true, top: 1200 });
    motion.apply();
    page.top = 100;
    motion.scroll();
    advance(16);
    scrollTo(0.2);
    advance(3000);
    expect(page.state).toBe(0);
    expect(page.rows.held).toBe(ZERO_ROWS);
    expect(page.counting.held).toBe(true);
  });

  it("starts the first time Nutrition is the state, and ends on the printed numbers with the stamp", () => {
    const { page, motion, advance, scrollTo } = fakePage({ held: true, top: 1200 });
    motion.apply();
    scrollTo(0.3);
    expect(page.state).toBe(1);
    expect(page.counting.held).toBe(true);
    expect(page.strip).toBe("0/0/0/0");
    advance(1500);
    expect(page.counting.held).toBe(true);
    expect(page.liveTotals).not.toBe("63/88/17/761");
    advance(1500);
    expect(page.rows.held).toBe(FINAL_ROWS);
    expect(page.liveTotals).toBe("63/88/17/761");
    expect(page.strip).toBe("63/88/17/761");
    expect(page.counting.held).toBe(false);
  });

  it("starts on a later visit to Nutrition if the first scroll skipped it", () => {
    const { page, motion, advance, scrollTo } = fakePage({ held: true, top: 1200 });
    motion.apply();
    scrollTo(0.6);
    advance(3000);
    expect(page.state).toBe(2);
    expect(page.rows.held).toBe(ZERO_ROWS);
    scrollTo(0.8);
    advance(3000);
    expect(page.rows.held).toBe(ZERO_ROWS);
    expect(page.strip).toBe("61/59/12/590");
    scrollTo(0.3);
    expect(page.state).toBe(1);
    expect(page.strip).toBe("0/0/0/0");
    advance(3000);
    expect(page.rows.held).toBe(FINAL_ROWS);
    expect(page.strip).toBe("63/88/17/761");
    expect(page.counting.held).toBe(false);
  });

  it("keeps one count running when the reader returns to Nutrition mid-count", () => {
    const { page, motion, advance, scrollTo } = fakePage({ held: true, top: 1200 });
    motion.apply();
    scrollTo(0.3);
    advance(100);
    scrollTo(0.55);
    scrollTo(0.3);
    advance(100);
    // Only the count's own frame: a second loop would add one, and outlive stop().
    expect(page.frames.size).toBe(1);
    motion.stop();
    expect(page.frames.size).toBe(0);
    expect(page.liveTotals).toBe("63/88/17/761");
  });

  it("never counts twice, across layouts too", () => {
    const { page, motion, advance, scrollTo } = fakePage({ held: true, top: 1200 });
    motion.apply();
    scrollTo(0.3);
    advance(3000);
    page.top = 1200;
    motion.apply();
    expect(page.counting.held).toBe(false);
    expect(page.strip).toBe("63/88/17/761");
    page.held = false;
    page.ownTop = 1500;
    motion.apply();
    expect(page.counting.stacked).toBe(false);
    expect(page.watching).toBeNull();
  });

  it("settles to the final numbers on a layout change or unmount, mid-count", () => {
    const { page, motion, advance, scrollTo } = fakePage({ held: true, top: 1200 });
    motion.apply();
    scrollTo(0.3);
    advance(1000);
    expect(page.rows.held).not.toBe(FINAL_ROWS);
    motion.stop();
    expect(page.rows.held).toBe(FINAL_ROWS);
    expect(page.liveTotals).toBe("63/88/17/761");
    expect(page.strip).toBe("63/88/17/761");
    expect(page.counting.held).toBe(false);
    expect(page.frames.size).toBe(0);
    expect(page.tracking).toBe(false);
    expect(page.scrollListening).toBe(false);
  });

  it("hides the stamp again when re-armed after a settle that never counted (strict mode, resize away and back)", () => {
    const { page, motion } = fakePage({ held: true, top: 1200 });
    motion.apply();
    motion.stop();
    expect(page.counting.held).toBe(false);
    motion.apply();
    expect(page.rows.held).toBe(ZERO_ROWS);
    expect(page.counting.held).toBe(true);
  });
});

describe("the totals strip while held", () => {
  it("jumps to the state's numbers on entering mid-section, then tweens on each change", () => {
    const { page, motion, advance, scrollTo } = fakePage({ held: true, top: -0.8 * (900 + 3 * 594 - 900) });
    motion.apply();
    expect(page.state).toBe(3);
    expect(page.label).toBe("Meal 2 after the changes");
    expect(page.strip).toBe("61/59/12/590");
    expect(page.frames.size).toBe(0);
    scrollTo(0.3);
    expect(page.label).toBe("Meal 2 total");
    advance(300);
    expect(page.strip).not.toBe("63/88/17/761");
    advance(500);
    expect(page.strip).toBe("63/88/17/761");
  });

  it("hides on Sign up and Training, and steps back on the way up", () => {
    const { page, motion, advance, scrollTo } = fakePage({ held: true, top: 300 });
    motion.apply();
    expect(page.state).toBe(0);
    expect(page.label).toBeNull();
    scrollTo(0.3);
    advance(800);
    expect(page.state).toBe(1);
    expect(page.label).toBe("Meal 2 total");
    expect(page.strip).toBe("63/88/17/761");
    scrollTo(0.55);
    expect(page.state).toBe(2);
    expect(page.label).toBeNull();
    scrollTo(0.8);
    advance(800);
    expect(page.strip).toBe("61/59/12/590");
    scrollTo(0.55);
    expect(page.label).toBeNull();
    scrollTo(0.3);
    advance(800);
    expect(page.state).toBe(1);
    expect(page.label).toBe("Meal 2 total");
    expect(page.strip).toBe("63/88/17/761");
    scrollTo(0.1);
    expect(page.state).toBe(0);
    expect(page.label).toBeNull();
  });

  it("follows a count still running on Nutrition, then leaves it for Adjust's numbers", () => {
    const { page, motion, advance, scrollTo } = fakePage({ held: true, top: 1200 });
    motion.apply();
    expect(page.counting.held).toBe(true);
    scrollTo(0.3);
    expect(page.state).toBe(1);
    advance(500);
    expect(page.counting.held).toBe(true);
    expect(page.strip).not.toBe("63/88/17/761");
    advance(3000);
    expect(page.rows.held).toBe(FINAL_ROWS);
    expect(page.strip).toBe("63/88/17/761");
    expect(page.counting.held).toBe(false);
    scrollTo(0.8);
    advance(800);
    expect(page.strip).toBe("61/59/12/590");
  });

  it("never lets a running count overwrite Adjust's numbers", () => {
    const { page, motion, advance, scrollTo } = fakePage({ held: true, top: 1200 });
    motion.apply();
    scrollTo(0.3);
    advance(100);
    scrollTo(0.8);
    advance(800);
    expect(page.counting.held).toBe(true);
    expect(page.strip).toBe("61/59/12/590");
    advance(3000);
    expect(page.counting.held).toBe(false);
    expect(page.rows.held).toBe(FINAL_ROWS);
    expect(page.strip).toBe("61/59/12/590");
  });

  it("leaves the hidden strip alone mid-count, and picks up the count's running totals on returning to Nutrition", () => {
    const { page, motion, advance, scrollTo } = fakePage({ held: true, top: 1200 });
    motion.apply();
    scrollTo(0.3);
    advance(100);
    scrollTo(0.8);
    advance(800);
    expect(page.strip).toBe("61/59/12/590");
    // Training: the strip fades out showing Adjust's numbers; the count runs on without writing it.
    scrollTo(0.55);
    const writes = page.stripWrites;
    advance(200);
    expect(page.counting.held).toBe(true);
    expect(page.stripWrites).toBe(writes);
    expect(page.strip).toBe("61/59/12/590");
    // Nutrition: the strip is the count's running totals on arrival.
    scrollTo(0.3);
    expect(page.state).toBe(1);
    expect(page.counting.held).toBe(true);
    expect(page.strip).not.toBe("61/59/12/590");
    expect(page.strip).toBe(page.liveTotals);
    advance(3000);
    expect(page.strip).toBe("63/88/17/761");
  });
});

describe("the stacked method", () => {
  it("adds no scroll listener; the Nutrition slip counts once it comes into view", () => {
    const { page, motion, advance } = fakePage({ held: false, top: 900, ownTop: 1400 });
    motion.apply();
    expect(page.everListened).toBe(false);
    expect(page.rows.stacked).toBe(ZERO_ROWS);
    expect(page.stackedStrip).toBe("0/0/0/0");
    expect(page.counting.stacked).toBe(true);
    page.watching?.();
    expect(page.watching).toBeNull();
    advance(3000);
    expect(page.rows.stacked).toBe(FINAL_ROWS);
    expect(page.stackedStrip).toBe("63/88/17/761");
    expect(page.counting.stacked).toBe(false);
    expect(page.everListened).toBe(false);
  });

  it("leaves a slip already reached, or any slip with reduced motion, at its final numbers", () => {
    for (const o of [{ ownTop: 500 }, { ownTop: 1400, reduced: true }]) {
      const { page, motion } = fakePage({ held: false, top: 0, ...o });
      motion.apply();
      expect(page.rows.stacked).toBe("");
      expect(page.counting.stacked).toBe(false);
      expect(page.watching).toBeNull();
    }
  });
});

describe("the phone hold", () => {
  it("leaves no frame behind when stopped right after holding (strict mode, effect re-run)", () => {
    const f = fakePage({ held: true, top: -700, mode: "phone", fitScrolls: true });
    f.motion.apply();
    expect(f.page.state).toBe(1);
    f.motion.stop();
    expect(f.page.frames.size).toBe(0);
    f.advance(32);
    expect(f.page.state).toBe(-1);
  });

  /** Scrolls the section's top `px` above the screen's top, then lets the frame run. */
  const scrollPast = (f: ReturnType<typeof fakePage>, px: number) => {
    f.page.top = -px;
    f.motion.scroll();
    f.advance(16);
  };

  it("steps a whole step of 75svh at a time, in both directions, with the same states as on large screens", () => {
    const f = fakePage({ held: true, top: 1200, mode: "phone" });
    f.motion.apply();
    expect(f.page.state).toBe(0);
    const seen = [0, 632, 633, 1265, 1266, 1898, 1899, 2532, 5000].map((px) => {
      scrollPast(f, px);
      return f.page.state;
    });
    expect(seen).toEqual([0, 0, 1, 1, 2, 2, 3, 3, 3]);
    scrollPast(f, 1000);
    expect(f.page.state).toBe(1);
    scrollPast(f, -300);
    expect(f.page.state).toBe(0);
  });

  it("counts the first time Nutrition is the state, and moves the strip as on large screens", () => {
    const f = fakePage({ held: true, top: 1200, mode: "phone" });
    f.motion.apply();
    expect(f.page.rows.held).toBe(ZERO_ROWS);
    scrollPast(f, 700);
    expect(f.page.state).toBe(1);
    expect(f.page.counting.held).toBe(true);
    f.advance(3000);
    expect(f.page.rows.held).toBe(FINAL_ROWS);
    expect(f.page.strip).toBe("63/88/17/761");
    expect(f.page.counting.held).toBe(false);
    scrollPast(f, 2000);
    f.advance(800);
    expect(f.page.label).toBe("Meal 2 after the changes");
    expect(f.page.strip).toBe("61/59/12/590");
  });

  it("pins only while the section's top is at or above the screen's top and its bottom at or below its bottom", () => {
    const f = fakePage({ held: true, top: 300, mode: "phone" });
    f.motion.apply();
    expect(f.page.pinned).toBe(false);
    scrollPast(f, 0);
    expect(f.page.pinned).toBe(true);
    scrollPast(f, 4 * 633);
    expect(f.page.pinned).toBe(true);
    scrollPast(f, 4 * 633 + 1);
    expect(f.page.pinned).toBe(false);
    scrollPast(f, 1000);
    expect(f.page.pinned).toBe(true);
    scrollPast(f, -1);
    expect(f.page.pinned).toBe(false);
    f.motion.stop();
    expect(f.page.pinned).toBe(false);
  });

  it("pins on a fragment landing that leaves the section's top a fraction of a pixel below the screen's", () => {
    const f = fakePage({ held: true, top: 0.4, mode: "phone" });
    f.motion.apply();
    expect(f.page.pinned).toBe(true);
    expect(f.page.state).toBe(0);
  });

  it("ends the pin with the pinned content's height (100svh), not the screen's, which grows as the address bar hides", () => {
    const f = fakePage({ held: true, top: 300, mode: "phone" });
    f.motion.apply();
    f.page.vh = 930;
    scrollPast(f, 4 * 633);
    expect(f.page.pinned).toBe(true);
    scrollPast(f, 4 * 633 + 1);
    expect(f.page.pinned).toBe(false);
  });

  it("stays on Sign up until the step is measured", () => {
    const f = fakePage({ held: true, top: 300, mode: "phone" });
    f.page.step = 0;
    f.motion.apply();
    scrollPast(f, 1500);
    expect(f.page.state).toBe(0);
  });

  it("never pins on large screens", () => {
    const f = fakePage({ held: true, top: 300 });
    f.motion.apply();
    f.scrollTo(0.5);
    expect(f.page.pinned).toBe(false);
  });
});
