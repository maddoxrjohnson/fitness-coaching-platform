import { isValidElement, type ReactElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import AskForm from "@/components/ask/AskForm";
import Page from "./page";

vi.mock("next/server", () => ({ connection: async () => {}, after: () => {} }));

/** The form as the page draws it for a link to it. */
async function formFor(query: Record<string, string>): Promise<ReactElement<{ call: boolean }>> {
  const panel = Page({ params: Promise.resolve({}), searchParams: Promise.resolve(query) }) as ReactElement<{ children: ReactElement<{ children: ReactElement }> }>;
  const ask = panel.props.children.props.children;
  const drawn = await (ask.type as (props: unknown) => Promise<ReactElement<{ children: ReactNode[] }>>)(ask.props);
  return drawn.props.children.find((c) => isValidElement(c) && c.type === AskForm) as ReactElement<{ call: boolean }>;
}

describe("the ask page", () => {
  it("opens the form as a free call request only for ?call=1", async () => {
    const opened = await Promise.all([{}, { call: "1" }, { call: "0" }].map(async (query) => (await formFor(query as Record<string, string>)).props.call));
    expect(opened).toEqual([false, true, false]);
  });
});
