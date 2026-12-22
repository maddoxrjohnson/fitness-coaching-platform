import { type ReactElement, type ReactNode, isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import AppError from "./error";

/** The first element of this type in the tree. */
function find(node: ReactNode, type: string): ReactElement<{ onClick?: () => void; children?: ReactNode }> | null {
  if (Array.isArray(node)) return node.map((n) => find(n, type)).find(Boolean) ?? null;
  if (!isValidElement<{ onClick?: () => void; children?: ReactNode }>(node)) return null;
  return node.type === type ? node : find(node.props.children, type);
}

describe("the coach app's error page", () => {
  it("loads the page again on Try again: Next's reset alone would show the same failed page", () => {
    const retry = vi.fn();
    const reset = vi.fn();
    const props = { error: new Error("secret detail"), retry, reset };
    find(AppError(props), "button")?.props.onClick?.();
    expect(retry).toHaveBeenCalledTimes(1);
    expect(reset).not.toHaveBeenCalled();
  });

  it("shows nothing of the error", () => {
    const html = renderToStaticMarkup(<AppError error={new Error("secret detail")} retry={() => {}} />);
    expect(html).toContain("Something went wrong");
    expect(html).not.toContain("secret detail");
  });
});
