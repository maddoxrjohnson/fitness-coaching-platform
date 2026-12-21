import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { IntakeState } from "@/app/intake/actions";
import { INTAKE_DONE } from "@/lib/intake/done-text";
import { LONG_MAX, QUESTIONS } from "@/lib/intake/questions";

// The form's state comes from useActionState; each test sets the result it renders.
let current: IntakeState = { status: "idle" };
/** The action the form gave useActionState. */
let given: ((prev: IntakeState, formData: FormData) => Promise<IntakeState>) | undefined;
vi.mock("react", async (original) => ({ ...(await original<typeof import("react")>()), useActionState: (action: typeof given) => ((given = action), [current, () => {}, false]) }));

const { answersFrom, default: IntakeForm, failSoft, NOT_SENT_MESSAGE, OLD_PAGE_MESSAGE } = await import("./IntakeForm");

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

describe("IntakeForm", () => {
  it("renders Submit disabled until hydration, and a native submit as a POST, so answers never go in a URL", () => {
    const html = render({ status: "idle" });
    expect(html.match(/<form[^>]*>/)?.[0]).toContain('method="post"');
    const button = html.match(/<button[^>]*type="submit"[^>]*>[^<]*<\/button>/)?.[0];
    expect(button).toMatch(/\sdisabled=""/);
    expect(button).toContain("Submit");
  });

  it("names the waiver's tick and signature and marks fields with an error, which early typing and the focus rely on", () => {
    const first = QUESTIONS[0].id;
    const html = render({ status: "error", message: "Fix the highlighted answers.", errors: { [first]: "e", agree: "e", signedName: "e" } });
    const controls = [...html.matchAll(/<(?:input|textarea)[^>]*>/g)].map((m) => m[0]);
    for (const n of [first, "agree", "signedName"]) expect(controls.find((c) => c.includes(` name="${n}"`)), n).toContain('aria-invalid="true"');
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

describe("the long answers", () => {
  it("say their limit, where the field names it as its description", () => {
    const html = render({ status: "idle" });
    for (const q of QUESTIONS.filter((x) => x.kind === "long")) {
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

describe("answersFrom", () => {
  it("keeps each kind of answer as the form does, and only the form's own questions", () => {
    const one = (kind: string) => QUESTIONS.find((q) => q.kind === kind)!.id;
    const [long, choice, multi] = [one("long"), one("choice"), one("multi")];
    expect(
      answersFrom({ text: { [long]: "Typed early", signedName: "Sam", "birthDate-month": "3", "birthDate-year": "2001", birthDate: "x" }, ticked: { [choice]: ["a"], [multi]: ["b", "c"], agree: ["on"] } }),
    ).toEqual({
      [long]: "Typed early",
      [choice]: "a",
      [multi]: ["b", "c"],
      "birthDate-month": "3",
      "birthDate-year": "2001",
    });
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
