import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import SiteError from "./error";
import NotFound from "./not-found";
import robots from "./robots";
import sitemap from "./sitemap";

afterEach(() => vi.unstubAllEnvs());

describe("robots.txt and sitemap.xml", () => {
  it("allows everything, and names the sitemap on the public site only", () => {
    vi.stubEnv("SITE_ONLY", "");
    expect(robots()).toEqual({ rules: { userAgent: "*", allow: "/" } });
    vi.stubEnv("SITE_ONLY", "1");
    expect(robots()).toEqual({ rules: { userAgent: "*", allow: "/" }, sitemap: "https://777training.com/sitemap.xml" });
  });

  it("lists only pages meant for search", () => {
    expect(sitemap().map((p) => p.url)).toEqual(["https://777training.com/", "https://777training.com/ask", "https://777training.com/privacy", "https://777training.com/terms"]);
  });
});

describe("the not-found page", () => {
  it("leads home and has the footer on the public site", () => {
    vi.stubEnv("COACH_ONLY", "");
    const html = renderToStaticMarkup(<NotFound />);
    expect(html).toContain("Page not found");
    expect(html).toContain("Back to the home page");
    expect(html).toContain('href="/privacy"');
  });

  it("leaves out the footer's public pages on the coach copy, which does not serve them", () => {
    vi.stubEnv("COACH_ONLY", "1");
    const html = renderToStaticMarkup(<NotFound />);
    expect(html).toContain("Back to the app");
    expect(html).not.toContain('href="/privacy"');
  });
});

describe("the error page", () => {
  it("shows nothing of the error", () => {
    const html = renderToStaticMarkup(<SiteError error={new Error("secret detail")} retry={() => {}} />);
    expect(html).toContain("Something went wrong");
    expect(html).not.toContain("secret detail");
  });
});
