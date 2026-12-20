import { describe, expect, it } from "vitest";
import SiteAnalytics, { stripQueryAndHash } from "./SiteAnalytics";

describe("stripQueryAndHash", () => {
  it("keeps the origin and path and drops the query string and hash", () => {
    expect(stripQueryAndHash({ type: "pageview", url: "https://777training.com/checkout/done?session_id=cs_live_abc#top" })).toEqual({
      type: "pageview",
      url: "https://777training.com/checkout/done",
    });
    expect(stripQueryAndHash({ type: "event", url: "https://dev.777training.com/intake?token=secret" }).url).toBe(
      "https://dev.777training.com/intake",
    );
  });

  it("leaves an address with no query or hash as it is", () => {
    expect(stripQueryAndHash({ type: "pageview", url: "https://777training.com/" }).url).toBe("https://777training.com/");
    expect(stripQueryAndHash({ type: "pageview", url: "https://777training.com/privacy" }).url).toBe("https://777training.com/privacy");
  });

  it("cuts a relative or unparseable address at the first ? or #", () => {
    expect(stripQueryAndHash({ type: "pageview", url: "/checkout/offer?x=1#y" }).url).toBe("/checkout/offer");
    expect(stripQueryAndHash({ type: "pageview", url: "/a#b?c" }).url).toBe("/a");
  });
});

describe("SiteAnalytics", () => {
  it("hands the stripper to the analytics component, so no event goes out with a query string", () => {
    expect(SiteAnalytics().props.beforeSend).toBe(stripQueryAndHash);
  });
});
