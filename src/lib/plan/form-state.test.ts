import { describe, expect, it } from "vitest";
import { reasonAfter } from "./form-state";

describe("reasonAfter", () => {
  it("empties the box once the reason is saved, and keeps it when the save was refused", () => {
    expect(reasonAfter({ status: "saved", message: "Saved as version 2." }, "Test reason", "Test reason")).toBe("");
    expect(reasonAfter({ status: "error", message: "Try again." }, "Test reason", "Test reason")).toBe("Test reason");
  });

  it("keeps the reason when there was nothing to save, as it was not recorded", () => {
    expect(reasonAfter({ status: "saved", message: "No changes to save." }, "Test reason", "Test reason")).toBe("Test reason");
  });

  it("keeps a reason typed while the save was running", () => {
    expect(reasonAfter({ status: "saved" }, "Test next reason", "Test reason")).toBe("Test next reason");
  });
});
