import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AskState } from "@/app/ask/actions";
import { runHook } from "@/components/dashboard/test-hook";

// The form's state comes from useActionState, mocked to what each test sets (idle at first).
let current: AskState = { status: "idle" };
vi.mock("react", async (original) => ({ ...(await original<typeof import("react")>()), useActionState: () => [current, () => {}, false] }));

const { default: AskForm, startTicked } = await import("./AskForm");

const render = (call: boolean, demo = false) => renderToStaticMarkup(<AskForm action={async (s) => s} demo={demo} call={call} />);
const box = (h: string) => h.match(/<input[^>]*id="call"[^>]*>/)?.[0] ?? "";

describe("startTicked", () => {
  const kept = (page: string, call: unknown) => ({ page, call });

  it("keeps a box changed before the page was ready, whatever was kept", () => {
    expect(startTicked(true, false, kept("call", "1"))).toBe(false);
    expect(startTicked(false, true, kept("question", "0"))).toBe(true);
  });

  it("otherwise takes the value kept across a reload, and with none leaves the box as drawn", () => {
    expect(startTicked(true, true, kept("call", "0"))).toBe(false);
    expect(startTicked(false, false, kept("question", "1"))).toBe(true);
    expect(startTicked(true, true, {})).toBeNull();
    expect(startTicked(false, undefined, kept("question", "yes"))).toBeNull();
  });

  it("leaves the box as drawn when the value was kept on the other of the two pages", () => {
    expect(startTicked(true, true, kept("question", "0"))).toBeNull();
    expect(startTicked(false, false, kept("call", "1"))).toBeNull();
  });
});

describe("AskForm", () => {
  it("opened for a call: the box ticked, the goal label, the times asked for, and a request button", () => {
    current = { status: "idle" };
    const h = render(true, true);
    expect(box(h)).toContain('checked=""');
    expect(h).toContain("Your goal, and anything you&#x27;d like to know");
    expect(h).toContain("When are you free for a call?");
    expect(h).toContain("This is a demo: your request is not kept or sent.");
    expect(h).toContain(">Send request<");
  });

  it("opened plainly: the box unticked and no times field", () => {
    current = { status: "idle" };
    const h = render(false, true);
    expect(box(h)).toContain('type="checkbox"');
    expect(box(h)).not.toContain("checked");
    expect(h).toContain(">Your question<");
    expect(h).not.toContain("When are you free for a call?");
    expect(h).toContain("This is a demo: your question is not kept or sent.");
    expect(h).toContain(">Send question<");
  });

  it("opens a call request after a question as its own form, with only the text typed so far", () => {
    // Next keeps the page when only ?call changes, and React keeps a form's box, thanks and errors while its key is the same.
    const [question, , request] = runHook([false, false, true], (call) => {
      const form = AskForm({ action: async (s) => s, demo: false, call }) as ReactElement<{ values: { body: string }; setValues: (v: object) => void }>;
      if (!call && form.props.values.body === "") form.props.setValues({ ...form.props.values, body: "Half a question" });
      return form;
    });
    expect(request.key).not.toBe(question.key);
    current = { status: "idle" };
    const h = renderToStaticMarkup(request);
    expect(box(h)).toContain('checked=""');
    expect(h).toContain(">Half a question</textarea>");
  });

  it("thanks the asker in the words of what they sent", () => {
    current = { status: "sent" };
    expect(render(true)).toContain("Thanks. I&#x27;ll reply to your email myself to set up the call.");
    expect(render(false)).toContain("Thanks. I&#x27;ll reply to your email myself.<");
    current = { status: "demo" };
    expect(render(true)).toContain("Demo only: your request was not kept or sent.");
    expect(render(false)).toContain("Demo only: your question was not kept or sent.");
  });
});
