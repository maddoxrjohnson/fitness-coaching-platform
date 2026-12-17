import { describe, expect, it } from "vitest";
import { CLIENT_FILE_TIME_ZONE, inRange } from "./plan-tab-prep";

describe("plan tab prep", () => {
  it("matches cells against ranges", () => {
    expect(inRange("I18", "I18:W69")).toBe(true);
    expect(inRange("F18", "I18:W69")).toBe(false);
    expect(inRange("O12", "L12:Q13")).toBe(true);
    expect(inRange("R12", "L12:Q13")).toBe(false);
    expect(inRange("AA5", "A1:Z9")).toBe(false);
  });
  it("uses a UTC file", () => {
    expect(CLIENT_FILE_TIME_ZONE).toBe("Etc/UTC");
  });
});
