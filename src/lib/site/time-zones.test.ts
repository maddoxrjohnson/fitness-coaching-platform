import { describe, expect, it } from "vitest";
import { canonicalZone } from "../applications/validate";
import { unlistedZone, zoneGroups, zoneLabel } from "./time-zones";

describe("zoneLabel", () => {
  it("reads as a place, with today's spelling", () => {
    expect(zoneLabel("Europe/London")).toBe("London");
    expect(zoneLabel("America/Argentina/San_Juan")).toBe("San Juan, Argentina");
    expect(zoneLabel("Asia/Calcutta")).toBe("Kolkata");
    expect(zoneLabel("Asia/Kolkata")).toBe("Kolkata");
  });

  it("leaves a name that is not a place as it is", () => {
    expect(zoneLabel("UTC")).toBe("UTC");
    expect(zoneLabel("Etc/GMT+5")).toBe("Etc/GMT+5");
  });
});

describe("zoneGroups", () => {
  const groups = zoneGroups();
  const all = groups.flatMap((g) => g.zones.map((z) => z.value));

  it("starts with the US zones under their everyday names", () => {
    expect(groups[0].label).toBe("United States");
    expect(groups[0].zones[0]).toEqual({ value: "America/New_York", label: "Eastern time (New York)" });
  });

  it("offers UTC and every zone the server knows exactly once, and the server's check takes each one", () => {
    expect([...all].sort()).toEqual([...new Set([...Intl.supportedValuesOf("timeZone"), "UTC"])].sort());
    expect(all.filter((z) => !canonicalZone(z))).toEqual([]);
  });

  it("gives no two zones of a group the same label", () => {
    for (const g of groups) expect(new Set(g.zones.map((z) => z.label)).size, g.label).toBe(g.zones.length);
  });
});

describe("unlistedZone", () => {
  const groups = [{ label: "Asia", zones: [{ value: "Asia/Calcutta", label: "Kolkata" }] }];

  it("gives a zone the menu lacks its own option", () => {
    expect(unlistedZone(groups, "Asia/Kolkata")).toEqual({ value: "Asia/Kolkata", label: "Kolkata" });
  });

  it("adds nothing for a zone in the menu, or for none", () => {
    expect(unlistedZone(groups, "Asia/Calcutta")).toBeNull();
    expect(unlistedZone(groups, "")).toBeNull();
  });
});
