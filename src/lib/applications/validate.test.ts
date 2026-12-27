import { describe, expect, it } from "vitest";
import { canonicalZone, EMAIL, PHONE, phoneError } from "./validate";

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

describe("a payer's phone number", () => {
  const NY = "America/New_York";

  it.each(["(555) 555-0100", "5555550100", "1 555 555 0100", "+1 555 555 0100", "(+1) 555-555-0100", "+44 7700 900123", "+44 (0)7700 900123", "+999 0100"])("takes %s", (phone) => {
    expect(phoneError(phone, NY)).toBeNull();
  });

  // Too short, a local number from abroad, a code that does not exist, a US number one digit short, letters.
  it.each(["1234567", "555-0100", "07700 900123", "0044 7700 900123", "447700900123", "+0 7700 900123", "+1 555 555 010", "555 555 0100 x2", "+"])("asks for the whole number for %s", (phone) => {
    expect(phoneError(phone, NY)).toMatch(/^Enter your full number with the area code\./);
  });

  it("asks for the country code where a local number can look like a US one", () => {
    expect(phoneError("9876543210", "Asia/Calcutta")).toMatch(/^Start with \+ and your country code/);
    expect(phoneError("+91 00000 00000", "Asia/Calcutta")).toBeNull();
    expect(phoneError("+1 555 555 0100", "Europe/Berlin")).toBeNull();
    for (const zone of ["Pacific/Honolulu", "America/Toronto", "UTC", ""]) expect(phoneError("5555550100", zone), zone).toBeNull();
  });

  it("asks for a number when there is none", () => {
    expect(phoneError("", NY)).toBe("Enter your phone number.");
  });
});
