import { DrizzleQueryError } from "drizzle-orm/errors";
import { describe, expect, it } from "vitest";
import { isVersionConflict } from "./save";

// All data here is made up.

/** A unique violation as the driver reports it. */
const uniqueViolation = (constraint: string) => Object.assign(new Error(`duplicate key value violates unique constraint "${constraint}"`), { code: "23505", constraint_name: constraint });

describe("isVersionConflict", () => {
  it("finds a unique violation of the plan version index, wrapped by drizzle or not", () => {
    const driver = uniqueViolation("plan_versions_client_version_uq");
    expect(isVersionConflict(driver)).toBe(true);
    expect(isVersionConflict(new DrizzleQueryError("insert into plan_versions ...", ["client-1", 1], driver))).toBe(true);
  });

  it("is false for another index's violation, another error and no error", () => {
    expect(isVersionConflict(new DrizzleQueryError("insert ...", [], uniqueViolation("clients_sheet_file_id_uq")))).toBe(false);
    expect(isVersionConflict(new DrizzleQueryError("insert ...", [], Object.assign(new Error("plan_versions_client_version_uq"), { code: "57014" })))).toBe(false);
    expect(isVersionConflict(new Error("connection lost"))).toBe(false);
    expect(isVersionConflict(undefined)).toBe(false);
  });
});
