import { describe, expect, it } from "vitest";
import { canonicalZone, EMAIL, PHONE } from "./validate";

// The checks the checkout form and the coach's contact details share.
describe("shared field checks", () => {
  it.each(["no-at.com", "a@b", "a b@c.com", "a@@c.com", "a@c..com"])("rejects email %s", (email) => {
    expect(EMAIL.test(email)).toBe(false);
  });

  it("accepts a plain email and phone shapes", () => {
    expect(EMAIL.test("alex@example.com")).toBe(true);
    expect(PHONE.test("+1 (555) 010-0100")).toBe(true);
    expect(PHONE.test("abc")).toBe(false);
  });

  it("gives the canonical zone name and rejects unknown zones and bare abbreviations", () => {
    expect(canonicalZone("america/new_york")).toBe("America/New_York");
    expect(canonicalZone("UTC")).toBe("UTC");
    expect(canonicalZone("Mars/Base")).toBeNull();
    expect(canonicalZone("EST")).toBeNull();
  });
});
