import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import FormLoading from "./FormLoading";

describe("FormLoading", () => {
  it("says JavaScript is needed only to a browser without it", () => {
    const html = renderToStaticMarkup(<FormLoading />);
    expect(html).toMatch(/<noscript>.*needs JavaScript.*<\/noscript>/);
    expect(html.replace(/<noscript>.*<\/noscript>/, "").replace(/<[^>]+>/g, "")).toBe("Loading");
  });
});
