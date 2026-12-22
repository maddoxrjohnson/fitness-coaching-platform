import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import TrainingSection from "./TrainingSection";
import { findInTree } from "./test-tree";

describe("TrainingSection", () => {
  it("keeps the focus on a row's name when Clear empties it, as the button then disables itself", () => {
    const sets: [string, string][][] = [];
    let tree: ReactNode = null;
    // Called inside a render, so its state works and its handlers can be reached without a browser.
    const Probe = () =>
      (tree = TrainingSection({
        get: (path) => (path === "training.days.mon.exercises.1.name" ? "Test press" : ""),
        set: (...pairs) => sets.push(pairs),
        edited: () => undefined,
        errors: {},
        exerciseNames: [],
      }));
    renderToStaticMarkup(<Probe />);
    const [clear] = findInTree(tree, (p) => p["aria-label"] === "Clear Monday exercise 2");
    const focus = vi.fn();
    const querySelector = vi.fn<(selector: string) => { focus: () => void }>(() => ({ focus }));
    vi.stubGlobal("requestAnimationFrame", (run: () => void) => run());
    vi.stubGlobal("document", { querySelector });
    try {
      (clear.props.onClick as () => void)();
    } finally {
      vi.unstubAllGlobals();
    }
    expect(sets).toEqual([["name", "warmupSets", "workingSets", "repRange", "rir", "notes"].map((f) => [`training.days.mon.exercises.1.${f}`, ""])]);
    expect(querySelector).toHaveBeenCalledWith('input[name="training.days.mon.exercises.1.name"]');
    expect(focus).toHaveBeenCalledOnce();
  });
});
