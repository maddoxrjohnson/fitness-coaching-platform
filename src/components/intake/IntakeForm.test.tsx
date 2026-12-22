import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { IntakeState } from "@/app/intake/actions";
import { INTAKE_DONE } from "@/lib/intake/done-text";
import { LONG_MAX, QUESTIONS, STEPS } from "@/lib/intake/questions";

// The form's state comes from useActionState; each test sets the result it renders.
let current: IntakeState = { status: "idle" };
/** The action the form gave useActionState. */
let given: ((prev: IntakeState, formData: FormData) => Promise<IntakeState>) | undefined;
/** The initial states the form gave useActionState, one per render. */
const initials: IntakeState[] = [];
/** When set, each render gets a new idle object, as a server render would were the initial state made afresh each time. */
let freshEachRender = false;
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useActionState: (action: typeof given, initial: IntakeState) => (
    (given = action), initials.push(initial), [freshEachRender ? { status: "idle" } : current, () => {}, false]
  ),
}));

const { default: IntakeForm, failSoft, NOT_SENT_MESSAGE, OLD_PAGE_MESSAGE } = await import("./IntakeForm");

function render(state: IntakeState, action = async (s: IntakeState) => s): string {
  current = state;
  return renderToStaticMarkup(
    <IntakeForm
      action={action}
      token="t"
      draftKey="intake-test"
      waiver="Waiver text"
      waiverVersion={1}
      waiverSha256={"a".repeat(64)}
      intro={<h1>Tell me about you</h1>}
      portal={<p>Portal line</p>}
      thisYear={2026}
    />,
  );
}

/** Text as renderToStaticMarkup escapes it. */
const escaped = (text: string) => text.replaceAll("'", "&#x27;");
const headings = (html: string) => [...html.matchAll(/<h1[^>]*>([^<]*)<\/h1>/g)].map((m) => m[1]);
/** The step heading's text. */
const stepTitle = (html: string) => /<h2[^>]*id="intake-step"[^>]*>(.*?)<\/h2>/.exec(html)?.[1].replaceAll("<!-- -->", "");
/** The names of the form's fields, in order. */
const names = (html: string) => [...new Set([...html.matchAll(/<(?:input|textarea|select)[^>]*\sname="([^"]+)"/g)].map((m) => m[1]))];
/** The form showing step `i`: a send's result with an error on a field there takes it to that step. */
const ON_STEP: IntakeState[] = [
  { status: "idle" },
  { status: "error", message: "Fix the highlighted answers.", errors: { meals: "e" } },
  { status: "error", message: "Fix the highlighted answers.", errors: { agree: "e" } },
];

describe("IntakeForm", () => {
  it("renders Next and Submit disabled until hydration, and a native submit as a POST, so answers never go in a URL", () => {
    for (const [i, label] of [[0, "Next"], [1, "Next"], [2, "Submit"]] as const) {
      const html = render(ON_STEP[i]);
      expect(html.match(/<form[^>]*>/)?.[0]).toContain('method="post"');
      const buttons = html.match(/<button[^>]*type="submit"[^>]*>[^<]*<\/button>/g) ?? [];
      expect(buttons, label).toHaveLength(1);
      expect(buttons[0]).toMatch(/\sdisabled=""/);
      expect(buttons[0]).toContain(label);
    }
  });

  it("names the waiver's tick and signature and marks fields with an error, which early typing and the focus rely on", () => {
    const first = QUESTIONS[0].id;
    const marked = (html: string, n: string) => [...html.matchAll(/<(?:input|textarea)[^>]*>/g)].map((m) => m[0]).find((c) => c.includes(` name="${n}"`));
    expect(marked(render({ status: "error", message: "Fix the highlighted answers.", errors: { [first]: "e" } }), first)).toContain('aria-invalid="true"');
    const html = render({ status: "error", message: "Fix the highlighted answers.", errors: { agree: "e", signedName: "e" } });
    for (const n of ["agree", "signedName"]) expect(marked(html, n), n).toContain('aria-invalid="true"');
  });

  it("shows the page's intro above the form until it is sent, errors included", () => {
    for (const state of [{ status: "idle" }, { status: "error", message: "Fix the highlighted answers.", errors: {} }] as IntakeState[]) {
      const html = render(state);
      expect(headings(html)).toEqual(["Tell me about you"]);
      expect(html.indexOf("Tell me about you")).toBeLessThan(html.indexOf("<form"));
    }
  });

  it("replaces the intro and form with one heading that says it was received", () => {
    const html = render({ status: "sent" });
    expect(headings(html)).toEqual([INTAKE_DONE.submitted.heading]);
    expect(html).toContain(escaped(INTAKE_DONE.submitted.text));
    expect(html).not.toContain("<form");
    expect(html).toContain('aria-describedby="intake-done-text"');
    expect(html).toContain(`id="intake-done-text"`);
    expect(html).toContain("Portal line");
  });

  it("shows the page's own heading and words for a link that closed while open", () => {
    for (const s of ["submitted", "repeat", "invalid", "expired", "confirming"] as const) {
      const html = render({ status: "closed", state: s });
      expect(headings(html), s).toEqual([INTAKE_DONE[s].heading]);
      expect(html, s).toContain(escaped(INTAKE_DONE[s].text));
      expect(html, s).not.toContain("<form");
      expect(html.includes("Portal line"), s).toBe(INTAKE_DONE[s].portal);
      expect(html.includes('href="/ask"'), s).toBe(s === "invalid" || s === "expired");
    }
  });
});

describe("rendering on the server", () => {
  it("gives useActionState one initial state for the page's life, and updates nothing as it first renders", () => {
    initials.length = 0;
    render({ status: "idle" });
    render({ status: "idle" });
    expect(initials).toHaveLength(2);
    expect(initials[0]).toBe(initials[1]);
    expect(initials[0]).toEqual({ status: "idle" });
    // A render that set state on its first pass would loop here: "Too many re-renders".
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    freshEachRender = true;
    try {
      expect(() => render({ status: "idle" })).not.toThrow();
    } finally {
      freshEachRender = false;
    }
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });
});

describe("the steps", () => {
  it("show one step at a time, its questions only, the waiver on the last", () => {
    for (const [i, state] of ON_STEP.entries()) {
      const html = render(state);
      expect(stepTitle(html), String(i)).toBe(`Step ${i + 1} of 3 · ${STEPS[i].title}`);
      const fields = names(html).filter((n) => n !== "agree" && n !== "signedName");
      expect(fields.map((n) => n.replace(/-(month|day|year)$/, "")).filter((n, j, all) => all.indexOf(n) === j), String(i)).toEqual(STEPS[i].ids.filter((id) => id !== "callTimes"));
      expect(names(html).includes("agree"), String(i)).toBe(i === 2);
      expect(html.includes(">Back</button>"), String(i)).toBe(i > 0);
    }
  });

  it("start on the first step with an empty progress bar, labelled and read as a share", () => {
    const html = render({ status: "idle" });
    const bar = html.match(/<div[^>]*role="progressbar"[^>]*>/)?.[0];
    expect(bar).toContain('aria-valuenow="0"');
    expect(bar).toContain('aria-valuemin="0"');
    expect(bar).toContain('aria-valuemax="100"');
    expect(bar).toContain('aria-label="Required answers filled in"');
    expect(html.indexOf('role="progressbar"')).toBeLessThan(html.indexOf('name="checkinDay"'));
  });

  it("open on the earliest step with an error from the send, its message by the button", () => {
    const html = render({ status: "error", message: "Fix the highlighted answers.", errors: { call: "Pick one.", health: "Answer this question.", agree: "e" } });
    expect(stepTitle(html)).toBe("Step 2 of 3 · Food and training");
    expect(html).toMatch(/<textarea[^>]*name="health"[^>]*aria-invalid="true"/);
    expect(html).toContain('role="alert">Fix the highlighted answers.</span>');
    expect(stepTitle(render({ status: "error", message: "m", errors: { "birthDate-year": "e", call: "e" } }))).toBe("Step 1 of 3 · About you");
    // A message with no field to fix (the connection, say) stays where it was sent from.
    expect(stepTitle(render({ status: "error", message: NOT_SENT_MESSAGE, errors: {} }))).toBe("Step 1 of 3 · About you");
  });
});

describe("the long answers", () => {
  it("say their limit, where the field names it as its description", () => {
    const html = ON_STEP.map((s) => render(s)).join("");
    // The call's times show only once a call is asked for.
    for (const q of QUESTIONS.filter((x) => x.kind === "long" && !x.showIf)) {
      expect(html, q.id).toMatch(new RegExp(`<textarea[^>]*id="${q.id}"[^>]*aria-describedby="${q.id}-hint"`));
      expect(new RegExp(`id="${q.id}-hint"[^>]*>([^<]*)<`).exec(html)?.[1], q.id).toContain(`Up to ${LONG_MAX} characters.`);
    }
  });
});

describe("the date of birth", () => {
  const menus = (html: string) => [...html.matchAll(/<select[^>]*>.*?<\/select>/g)].map((m) => m[0]);

  it("is three named menus in a labelled group, month, day and year, each starting unpicked", () => {
    const html = render({ status: "idle" });
    expect(html).toMatch(/<fieldset[^>]*><legend[^>]*>Date of birth<\/legend>/);
    const [month, day, year] = menus(html);
    expect(menus(html)).toHaveLength(3);
    for (const [menu, part, label] of [[month, "month", "Month"], [day, "day", "Day"], [year, "year", "Year"]]) {
      expect(menu).toContain(`name="birthDate-${part}"`);
      expect(menu).toContain(`aria-label="${label}"`);
      expect(menu).toContain(`autoComplete="bday-${part}"`);
      expect(menu).toMatch(new RegExp(`<option value="" selected="">${label}</option>`));
    }
    expect([...month.matchAll(/<option value="(\d+)">([^<]*)</g)].map((m) => m[2])).toEqual([
      "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ]);
    expect([...day.matchAll(/<option value="(\d+)"/g)].map((m) => m[1])).toEqual(Array.from({ length: 31 }, (_, i) => String(i + 1)));
    const years = [...year.matchAll(/<option value="(\d+)"/g)].map((m) => Number(m[1]));
    expect([years[0], years.at(-1), years.length]).toEqual([2026, 1926, 101]);
    expect(html.indexOf('name="birthDate-month"')).toBeLessThan(html.indexOf('name="height"'));
  });

  it("marks exactly the menus the send found at fault, so the focus lands on the first of them", () => {
    // As validateIntake answers a send with the month picked and the day and year not.
    const message = "Pick the month, day and year.";
    const html = render({ status: "error", message: "Fix the highlighted answers.", errors: { birthDate: message, "birthDate-day": message, "birthDate-year": message } });
    const [month, day, year] = menus(html);
    expect(month).not.toContain("aria-invalid");
    expect(day).toContain('aria-invalid="true"');
    expect(year).toContain('aria-invalid="true"');
    const firstMarked = [...html.matchAll(/<(?:select|input|textarea)[^>]*>/g)].map((m) => m[0]).find((c) => c.includes('aria-invalid="true"'));
    expect(firstMarked).toContain('name="birthDate-day"');
    expect(html).toContain(`<span id="birthDate-err" class="apply-err">${message}</span>`);
  });
});

describe("failSoft", () => {
  const fd = () => new FormData();

  it("passes the action's result through", async () => {
    const result: IntakeState = { status: "sent", waitlisted: true };
    expect(await failSoft(async () => result)({ status: "idle" }, fd())).toBe(result);
  });

  it("turns a call that fails in the browser into a message, and the next press sends again", async () => {
    const action = vi.fn<() => Promise<IntakeState>>().mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValueOnce({ status: "sent" });
    const safe = failSoft(action);
    const first = await safe({ status: "idle" }, fd());
    expect(first).toEqual({ status: "error", message: NOT_SENT_MESSAGE, errors: {} });
    expect(await safe(first, fd())).toEqual({ status: "sent" });
    expect(action).toHaveBeenCalledTimes(2);
  });

  it("says to reload when the site no longer knows the page's form", async () => {
    const { UnrecognizedActionError } = await import("next/dist/client/components/unrecognized-action-error");
    const safe = failSoft(async () => {
      throw new UnrecognizedActionError("Server Action was not found on the server.");
    });
    expect(await safe({ status: "idle" }, fd())).toEqual({ status: "error", message: OLD_PAGE_MESSAGE, errors: {} });
  });

  it("is what the form sends through", async () => {
    render({ status: "idle" }, async () => {
      throw new TypeError("Failed to fetch");
    });
    expect(await given?.({ status: "idle" }, fd())).toEqual({ status: "error", message: NOT_SENT_MESSAGE, errors: {} });
  });
});
