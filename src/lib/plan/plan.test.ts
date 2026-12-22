import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import * as schema from "../../db/schema";
import { applyMigrations } from "../../db/migrate-sql";
import { diffPlans } from "./diff";
import { savePlan } from "./save";
import { emptyPlan, targetCalories, type Plan } from "./types";
import { validatePlan } from "./validate";
import { testPg } from "../../db/test-pg";

const planWith = (mut: (p: Plan) => void): Plan => {
  const p = structuredClone(emptyPlan());
  p.targets.high = { meals: 5, protein: 220, carbs: 380, fat: 60, fiber: 40, sodiumMg: 3000, potassiumMg: 3500, intraCarbs: 40, intraOn: true, water: null };
  mut(p);
  return p;
};

describe("targetCalories", () => {
  it("is protein x4 + carbs x4 + fat x9", () => {
    expect(targetCalories({ protein: 220, carbs: 380, fat: 60 })).toBe(220 * 4 + 380 * 4 + 60 * 9);
  });
});

describe("diffPlans", () => {
  it("returns nothing for identical plans", () => {
    expect(diffPlans(planWith(() => {}), planWith(() => {}))).toEqual([]);
  });
  it("reports each changed field with old and new values, sorted by path", () => {
    const a = planWith(() => {});
    const b = planWith((p) => {
      p.targets.low.carbs = 165;
      p.cardio.weeklyMinutes = 150;
      p.rotation.fri.diet = "refeed";
    });
    expect(diffPlans(a, b)).toEqual([
      { fieldPath: "cardio.weeklyMinutes", oldValue: 0, newValue: 150 },
      { fieldPath: "rotation.fri.diet", oldValue: "low", newValue: "refeed" },
      { fieldPath: "targets.low.carbs", oldValue: 0, newValue: 165 },
    ]);
  });
});

describe("validatePlan", () => {
  it("accepts a plan, including numbers submitted as strings", () => {
    const raw = JSON.parse(JSON.stringify(planWith(() => {})));
    raw.targets.high.protein = "225";
    const r = validatePlan(raw);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.plan.targets.high.protein).toBe(225);
  });
  it("rejects out-of-range, non-numeric, fractional-integer and bad-enum values with a message per field", () => {
    const raw = JSON.parse(JSON.stringify(planWith(() => {})));
    raw.targets.high.protein = -5;
    raw.targets.low.carbs = "abc";
    raw.targets.high.meals = 4.5;
    raw.rotation.mon.diet = "cheat";
    raw.cardio.stepGoal = 1e9;
    const r = validatePlan(raw);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(Object.keys(r.errors).sort()).toEqual(
        ["cardio.stepGoal", "rotation.mon.diet", "targets.high.meals", "targets.high.protein", "targets.low.carbs"].sort(),
      );
    }
  });
  it("trims cardio notes, defaults them for older plans, and rejects long or non-text notes", () => {
    const raw = JSON.parse(JSON.stringify(planWith(() => {})));
    raw.cardio.notes = "  Zone 2, easy pace  ";
    const ok = validatePlan(raw);
    expect(ok.ok && ok.plan.cardio.notes).toBe("Zone 2, easy pace");
    delete raw.cardio.notes;
    const old = validatePlan(raw);
    expect(old.ok && old.plan.cardio.notes).toBe("");
    raw.cardio.notes = "x".repeat(301);
    const long = validatePlan(raw);
    expect(!long.ok && Object.keys(long.errors)).toEqual(["cardio.notes"]);
    raw.cardio.notes = 5;
    const bad = validatePlan(raw);
    expect(!bad.ok && Object.keys(bad.errors)).toEqual(["cardio.notes"]);
  });
  it("rejects input that is not an object", () => {
    expect(validatePlan(null).ok).toBe(false);
    expect(validatePlan("x").ok).toBe(false);
  });
});

describe("savePlan", () => {
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let clientId: string;

  beforeAll(async () => {
    const pg = testPg();
    await applyMigrations((s) => pg.exec(s));
    db = drizzle(pg, { schema });
    const [c] = await db
      .insert(schema.clients)
      .values({ displayName: "Test Client", timezone: "America/New_York" })
      .returning({ id: schema.clients.id });
    clientId = c.id;
  });

  it("creates version 1 with no change rows", async () => {
    expect(await savePlan(db, { clientId, plan: planWith(() => {}) })).toEqual({ version: 1, changed: 0, first: true });
    const rows = await db.select().from(schema.planChanges).where(eq(schema.planChanges.clientId, clientId));
    expect(rows).toHaveLength(0);
  });

  it("does nothing when the plan is unchanged", async () => {
    expect(await savePlan(db, { clientId, plan: planWith(() => {}) })).toEqual({ version: 1, changed: 0 });
    const v = await db.select().from(schema.planVersions).where(eq(schema.planVersions.clientId, clientId));
    expect(v).toHaveLength(1);
  });

  it("saves a new version with field-level changes, the reason, and an audit entry without personal data", async () => {
    const r = await savePlan(db, {
      clientId,
      reason: "  weight stalled two weeks  ",
      plan: planWith((p) => {
        p.targets.high.carbs = 360;
        p.cardio.weeklyMinutes = 150;
      }),
    });
    expect(r).toEqual({ version: 2, changed: 2 });
    const rows = await db.select().from(schema.planChanges).where(eq(schema.planChanges.clientId, clientId));
    expect(rows.map((x) => [x.fieldPath, x.oldValue, x.newValue, x.reason]).sort()).toEqual([
      ["cardio.weeklyMinutes", 0, 150, "weight stalled two weeks"],
      ["targets.high.carbs", 380, 360, "weight stalled two weeks"],
    ]);
    const audit = await db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "plan.update"));
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit[0].meta)).not.toContain("Test Client");
    expect(audit[0].meta).toEqual({ version: 2, fields: ["cardio.weeklyMinutes", "targets.high.carbs"] });
  });

  it("records only real edits when the stored plan predates newer fields", async () => {
    const [c] = await db
      .insert(schema.clients)
      .values({ displayName: "Old Plan", timezone: "America/New_York" })
      .returning({ id: schema.clients.id });
    const old = structuredClone(planWith(() => {})) as unknown as { meals: Record<string, Record<string, unknown>[]> };
    for (const list of Object.values(old.meals)) for (const m of list) { delete m.salt; delete m.noSalt; }
    await db.insert(schema.planVersions).values({ clientId: c.id, version: 1, data: old });
    const res = await savePlan(db, { clientId: c.id, plan: planWith((p) => { p.targets.high.protein += 5; }) });
    expect(res.changed).toBe(1);
  });
});
