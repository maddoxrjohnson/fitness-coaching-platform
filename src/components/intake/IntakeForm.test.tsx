import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { IntakeState } from "@/app/intake/actions";
import { INTAKE_DONE } from "@/lib/intake/done-text";

// The form's state comes from useActionState; each test sets the result it renders.
let current: IntakeState = { status: "idle" };
vi.mock("react", async (original) => ({ ...(await original<typeof import("react")>()), useActionState: () => [current, () => {}, false] }));

const { default: IntakeForm } = await import("./IntakeForm");

function render(state: IntakeState): string {
  current = state;
  return renderToStaticMarkup(
    <IntakeForm
      action={async (s) => s}
      token="t"
      waiver="Waiver text"
      waiverVersion={1}
      waiverSha256={"a".repeat(64)}
      intro={<h1>Tell me about you</h1>}
      portal={<p>Portal line</p>}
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
    for (const s of ["submitted", "repeat", "invalid", "confirming"] as const) {
      const html = render({ status: "closed", state: s });
      expect(headings(html), s).toEqual([INTAKE_DONE[s].heading]);
      expect(html, s).toContain(escaped(INTAKE_DONE[s].text));
      expect(html, s).not.toContain("<form");
      expect(html.includes("Portal line"), s).toBe(INTAKE_DONE[s].portal);
    }
  });
});
