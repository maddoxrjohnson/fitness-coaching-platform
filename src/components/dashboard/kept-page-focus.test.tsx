import { type ReactElement, type RefObject } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MASTER_STANDARD_TEXTS } from "@/lib/plan/standard-texts-master";
import { initialFlow } from "./billing/link-flow";
import StripeLinkFlow from "./billing/StripeLinkFlow";
import CheckSaveStep from "./bring-in/CheckSaveStep";
import ConvertStep from "./bring-in/ConvertStep";
import IntakeActions from "./IntakeActions";
import OfferSpotButton from "./questions/OfferSpotButton";
import SheetLookRow from "./sheet-look/SheetLookRow";
import StandardTextsDefaultsForm from "./StandardTextsDefaultsForm";

// Next keeps a page it navigates away from and runs all its effects again on the way back (React Activity). There is no
// DOM in these tests, so effects and refs are kept here: a render runs the effects whose dependencies changed, as React
// would, and `comeBack` runs them all.
const page = vi.hoisted(() => ({
  states: [] as unknown[],
  booleans: false,
  effects: [] as { run: () => unknown; deps: unknown[] | undefined }[],
  refs: [] as RefObject<unknown>[],
  calls: { state: 0, ref: 0 },
  focused: 0,
}));
vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();
  const element = { focus: () => void page.focused++, select: () => {}, disabled: false };
  return {
    ...react,
    useActionState: (_action: unknown, idle: unknown) => [page.states[page.calls.state++] ?? idle, () => {}, false],
    useEffect: (run: () => unknown, deps?: unknown[]) => void page.effects.push({ run, deps }),
    // Only StripeLinkFlow has a reducer.
    useReducer: (_reducer: unknown, arg: unknown, init: (arg: unknown) => unknown) => [page.states[page.calls.state++] ?? init(arg), () => {}],
    useRef: (initial: unknown) => (page.refs[page.calls.ref++] ??= { current: initial ?? element }),
    // Only the open confirm of ConvertStep and SheetLookRow is told apart: the one state of each that starts false.
    useState: (initial: unknown) => (initial === false && page.booleans ? [true, () => {}] : react.useState(initial)),
  };
});

const render = (what: ReactElement, ...states: unknown[]) => {
  const before = page.effects;
  page.effects = [];
  page.states = states;
  page.calls = { state: 0, ref: 0 };
  renderToStaticMarkup(what);
  page.effects.forEach(({ run, deps }, i) => {
    if (!before[i] || !deps || deps.some((d, j) => d !== before[i].deps?.[j])) run();
  });
};
const comeBack = () => page.effects.forEach(({ run }) => run());

beforeEach(() => {
  Object.assign(page, { states: [], booleans: false, effects: [], refs: [], focused: 0 });
  const body = {};
  vi.stubGlobal("document", { getElementById: () => ({ focus: () => void page.focused++ }), activeElement: body, body });
});
afterEach(() => void vi.unstubAllGlobals());

const step = <CheckSaveStep clientId="c1" action={async (s) => s} ready what="the plan read" />;
const answer = { status: "done", mode: "check", message: "Checked.", result: { ok: true, message: "", lines: [], counts: {}, problems: [], warnings: [] } };
const intake = <IntakeActions clientId="c1" unreadUpTo="2026-10-20T15:00:00.000Z" canMakeLink hasIntake headingId="intake-heading" />;
const saved = { status: "saved", message: "Saved." };
const made = { status: "made", url: "https://example.com/intake" };
const matches = { status: "done", customers: [], guestPayments: [], fixedCustomerId: null, goneCustomerId: null, searchedId: null };

describe("focus after an answer, on a page Next keeps", () => {
  it.each<[string, ReactElement, unknown[]]>([
    ["a new pay link", <OfferSpotButton key="1" checkoutId="c1" offered={false} />, [made]],
    ["an intake marked read", intake, [saved]],
    ["a new intake link", intake, [undefined, made]],
    ["the standard texts saved", <StandardTextsDefaultsForm key="2" current={MASTER_STANDARD_TEXTS} />, [saved]],
    ["a bring-in step's Check", step, [answer]],
    ["what Stripe has for a client", <StripeLinkFlow key="4" clientId="c1" mode="link" />, [{ ...initialFlow("c1"), step: "find", found: matches }]],
    ["a trial copy", <ConvertStep key="3" clientId="c1" ready />, [undefined, { ...answer, mode: "copy" }]],
  ])("moves once for %s, and not again on the way back to the page", (_what, what, states) => {
    render(what);
    expect(page.focused).toBe(0);
    render(what, ...states);
    expect(page.focused).toBe(1);
    comeBack();
    expect(page.focused).toBe(1);
  });

  it("moves to the outcome when a step is done and its buttons go, and not again on the way back", () => {
    render(step);
    render(<CheckSaveStep {...step.props} ready={false} />);
    expect(page.focused).toBe(1);
    comeBack();
    expect(page.focused).toBe(1);
  });

  it.each<[string, ReactElement]>([
    ["Apply", <ConvertStep key="1" clientId="c1" ready />],
    ["Restyle", <SheetLookRow key="2" row={{ key: "template", label: "Template", client: false, set: true }} />],
  ])("moves to %s's confirm when it opens, and not again on the way back", (_what, what) => {
    render(what);
    page.booleans = true;
    render(what);
    expect(page.focused).toBe(1);
    comeBack();
    expect(page.focused).toBe(1);
  });
});
