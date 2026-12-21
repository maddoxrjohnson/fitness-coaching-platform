import { describe, expect, it } from "vitest";
import { ageOn, dateParts, isoDate, latestDate, longDate } from "./dates";

describe("the intake's dates", () => {
  it("makes real calendar days only", () => {
    expect(isoDate(2001, 3, 14)).toBe("2001-03-14");
    expect(isoDate(2000, 2, 29)).toBe("2000-02-29");
    expect(isoDate(1900, 2, 29)).toBeNull();
    expect(isoDate(2001, 2, 29)).toBeNull();
    expect(isoDate(2001, 13, 1)).toBeNull();
    expect(dateParts("2001-02-30")).toBeNull();
    expect(dateParts("2001-3-14")).toBeNull();
    expect(dateParts(20010314)).toBeNull();
  });

  it("counts whole years, a 29 February birthday ageing on 1 March", () => {
    expect(ageOn("2001-03-14", "2026-03-13")).toBe(24);
    expect(ageOn("2001-03-14", "2026-03-14")).toBe(25);
    expect(ageOn("2008-02-29", "2026-02-28")).toBe(17);
    expect(ageOn("2008-02-29", "2026-03-01")).toBe(18);
  });

  it("writes a birthday out, and knows the date it is somewhere on Earth", () => {
    expect(longDate("2001-03-14")).toBe("14 March 2001");
    expect(latestDate(new Date("2026-12-31T09:59:00Z"))).toBe("2026-12-31");
    expect(latestDate(new Date("2026-12-31T10:00:00Z"))).toBe("2027-01-01");
  });
});
