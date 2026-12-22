import type { FormEvent, ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExceptionFormState } from "@/app/app/actions";
import MoveCheckin from "./MoveCheckin";
import { findInTree } from "./plan/test-tree";

// There is no DOM in these tests: the action's answer, the effects and the form's ref are kept here.
const page = vi.hoisted(() => ({
  answer: { status: "idle" } as ExceptionFormState,
  sent: [] as unknown[],
  effects: [] as (() => unknown)[],
  refs: [] as { current: unknown }[],
  calls: 0,
  resets: 0,
}));
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useActionState: () => [page.answer, (data: unknown) => void page.sent.push(data), false],
  useEffect: (run: () => unknown) => void page.effects.push(run),
  useRef: (initial: unknown) => (page.refs[page.calls++] ??= { current: initial ?? { reset: () => void page.resets++ } }),
  startTransition: (run: () => void) => run(),
}));

const render = (answer: ExceptionFormState): ReactElement => {
  Object.assign(page, { answer, effects: [], calls: 0 });
  const tree = MoveCheckin({ clientId: "c1", exceptions: [], suggestedDate: "2026-11-16" });
  page.effects.forEach((run) => run());
  return tree;
};

beforeEach(() => {
  Object.assign(page, { sent: [], refs: [], resets: 0 });
  vi.stubGlobal("FormData", class { constructor(readonly form: unknown) {} });
});
afterEach(() => void vi.unstubAllGlobals());

describe("MoveCheckin", () => {
  it("sends the form itself, so React does not clear it after the answer", () => {
    const [form] = findInTree(render({ status: "idle" }), (props) => "action" in props);
    const event = { preventDefault: vi.fn(), currentTarget: "the form" };
    (form.props.onSubmit as (e: FormEvent) => void)(event as never);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(page.sent).toEqual([{ form: "the form" }]);
  });

  it("keeps what was typed when the move is refused, and clears it once when a move is saved", () => {
    render({ status: "idle" });
    render({ status: "error", message: "Fix the highlighted fields.", errors: { deadlineHour: "Use an hour from 0 to 23" } });
    expect(page.resets).toBe(0);
    const saved: ExceptionFormState = { status: "saved", message: "Check-in day moved." };
    render(saved);
    render(saved);
    expect(page.resets).toBe(1);
  });
});
