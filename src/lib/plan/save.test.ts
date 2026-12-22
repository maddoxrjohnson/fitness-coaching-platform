import { DrizzleQueryError } from "drizzle-orm/errors";
import { describe, expect, it } from "vitest";
import type { Db } from "../../db/types";
import { isVersionConflict, PlanExists, PlanMoved, savePlan } from "./save";
import { emptyPlan } from "./types";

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

describe("savePlan, beaten to its version by another save", () => {
  const conflict = new DrizzleQueryError("insert into plan_versions ...", ["client-1", 2], uniqueViolation("plan_versions_client_version_uq"));
  const failing = (e: Error) => ({ transaction: async () => Promise.reject(e) }) as unknown as Db;
  const save = (e: Error, more: { base?: string; firstOnly?: boolean }) => savePlan(failing(e), { clientId: "client-1", plan: emptyPlan(), ...more });

  it("says so by what the caller asked for, and passes any other error on", async () => {
    await expect(save(conflict, { base: "1-test" })).rejects.toThrow(PlanMoved);
    await expect(save(conflict, { base: "0" })).rejects.toThrow(PlanMoved);
    await expect(save(conflict, { firstOnly: true })).rejects.toThrow(PlanExists);
    await expect(save(conflict, {})).rejects.toBe(conflict);
    const other = new Error("connection lost");
    await expect(save(other, { base: "1-test" })).rejects.toBe(other);
  });
});
