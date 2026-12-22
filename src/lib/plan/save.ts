import { createHash } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import type { Db } from "../../db/types";
import { isUniqueViolation } from "../../db/unique-violation";
import { auditLog, planChanges, planVersions } from "../../db/schema";
import { diffPlans } from "./diff";
import { type Plan, withDefaults } from "./types";

type SavePlanInput = {
  clientId: string;
  plan: Plan;
  /** The coach's own note on why; stored on every field change. */
  reason?: string | null;
  effectiveFromWeek?: number | null;
  /** Save only as the client's first plan: refused (`PlanExists`) when one is saved already, checked in the transaction. */
  firstOnly?: boolean;
  /**
   * The `planStamp` of the saved plan this one was edited from: refused (`PlanMoved`) when the saved plan is another one by
   * now, checked in the transaction. Not for an unchanged plan, which has nothing to save over.
   */
  base?: string;
};

/**
 * Names the exact plan saved: its version and a digest of its data, as the coaching history import fills in version 1
 * without a new number (src/lib/sheets/coaching-history.ts). "0" before a client's first plan.
 */
export const planStamp = (saved: { version: number; data: unknown } | undefined): string =>
  saved ? `${saved.version}-${createHash("sha256").update(JSON.stringify(saved.data)).digest("hex").slice(0, 16)}` : "0";

/** Thrown by `savePlan` with `firstOnly` when the client already has a plan, or another first plan won the race. */
export class PlanExists extends Error {
  constructor() {
    super("This client has a saved plan already.");
  }
}

/** Thrown by `savePlan` with `base` when the saved plan is another one by now, or another save won the race. */
export class PlanMoved extends Error {
  constructor() {
    super("This plan changed meanwhile.");
  }
}

/** Two saves at once: the second broke the plan version index. */
export const isVersionConflict = (e: unknown) => isUniqueViolation(e, "plan_versions_client_version_uq");

/**
 * Saves a plan as a new numbered version and records each changed field (old to new) with the coach's reason.
 * Saving an unchanged plan does nothing. The first plan for a client is a version with no change rows (`first`).
 */
export async function savePlan(db: Db, input: SavePlanInput): Promise<{ version: number; changed: number; first?: true }> {
  const reason = input.reason?.trim().slice(0, 500) || null;
  const saved = db.transaction(async (tx) => {
    const [latest] = await tx
      .select()
      .from(planVersions)
      .where(eq(planVersions.clientId, input.clientId))
      .orderBy(desc(planVersions.version))
      .limit(1);

    if (input.firstOnly && latest) throw new PlanExists();
    // Plans saved before a field existed are filled first, so only real edits are recorded.
    const before = latest ? withDefaults(latest.data) : null;
    const changes = before ? diffPlans(before, input.plan) : [];
    if (latest && changes.length === 0) return { version: latest.version, changed: 0 };
    if (input.base !== undefined && input.base !== planStamp(latest)) throw new PlanMoved();

    const version = (latest?.version ?? 0) + 1;
    const [row] = await tx
      .insert(planVersions)
      .values({
        clientId: input.clientId,
        version,
        data: input.plan,
        effectiveFromWeek: input.effectiveFromWeek ?? null,
      })
      .returning({ id: planVersions.id });

    if (changes.length > 0) {
      await tx.insert(planChanges).values(
        changes.map((c) => ({
          clientId: input.clientId,
          planVersionId: row.id,
          fieldPath: c.fieldPath,
          oldValue: c.oldValue,
          newValue: c.newValue,
          reason,
        })),
      );
    }
    await tx.insert(auditLog).values({
      action: before ? "plan.update" : "plan.create",
      entity: "client",
      entityId: input.clientId,
      meta: { version, fields: changes.map((c) => c.fieldPath) },
    });
    return { version, changed: changes.length, ...(!before && { first: true as const }) };
  });
  // Two saves at once: the second one's version breaks the unique index.
  return saved.catch((e) => {
    if (!isVersionConflict(e)) throw e;
    throw input.firstOnly ? new PlanExists() : input.base !== undefined ? new PlanMoved() : e;
  });
}
