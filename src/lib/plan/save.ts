import { desc, eq } from "drizzle-orm";
import type { Db } from "../../db/types";
import { auditLog, planChanges, planVersions } from "../../db/schema";
import { diffPlans } from "./diff";
import { type Plan, withDefaults } from "./types";

export type SavePlanInput = {
  clientId: string;
  plan: Plan;
  /** The coach's own note on why; stored on every field change. */
  reason?: string | null;
  effectiveFromWeek?: number | null;
  /** Save only as the client's first plan: refused (`PlanExists`) when one is saved already, checked in the transaction. */
  firstOnly?: boolean;
};

/** Thrown by `savePlan` with `firstOnly` when the client already has a plan, or another first plan won the race. */
export class PlanExists extends Error {
  constructor() {
    super("This client has a saved plan already.");
  }
}

/** True for a unique violation of the plan version index (drizzle may wrap the driver error). */
export function isVersionConflict(e: unknown): boolean {
  type Err = { code?: string; constraint_name?: string; constraint?: string; message?: string; cause?: unknown };
  for (let err = e as Err | undefined, i = 0; err && i < 3; err = err.cause as Err | undefined, i++) {
    if (err.code === "23505" && `${err.constraint_name ?? err.constraint ?? err.message ?? ""}`.includes("plan_versions_client_version_uq")) return true;
  }
  return false;
}

/**
 * Saves a plan as a new numbered version and records each changed field (old to new) with the coach's reason.
 * Saving an unchanged plan does nothing. The first plan for a client is a version with no change rows.
 */
export async function savePlan(db: Db, input: SavePlanInput): Promise<{ version: number; changed: number }> {
  const reason = input.reason?.trim().slice(0, 500) || null;
  const saved = db.transaction(async (tx) => {
    const [latest] = await tx
      .select()
      .from(planVersions)
      .where(eq(planVersions.clientId, input.clientId))
      .orderBy(desc(planVersions.version))
      .limit(1);

    // Plans saved before a field existed are filled first, so only real edits are recorded.
    if (input.firstOnly && latest) throw new PlanExists();
    const before = latest ? withDefaults(latest.data) : null;
    const changes = before ? diffPlans(before, input.plan) : [];
    if (latest && changes.length === 0) return { version: latest.version, changed: 0 };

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
    return { version, changed: changes.length };
  });
  // Two first saves at once: the second one's version 1 breaks the unique index.
  return input.firstOnly
    ? saved.catch((e) => {
        throw isVersionConflict(e) ? new PlanExists() : e;
      })
    : saved;
}
