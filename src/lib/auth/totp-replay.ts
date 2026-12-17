import { eq, sql } from "drizzle-orm";
import { authTotp } from "../../db/schema";
import type { Db } from "../../db/types";

/**
 * The TOTP replay guard, kept in Postgres so a code works once across every server instance. Sign-in reads the last
 * accepted step, verifies the code against it, and then claims the step with a compare-and-set that only moves it
 * strictly forward; a lost race (another instance took this step or a later one) means the code is refused.
 */

const ID = "coach";

/** The last accepted step, or -1 when none has been. */
export async function lastTotpStep(db: Db): Promise<number> {
  const [row] = await db.select({ lastStep: authTotp.lastStep }).from(authTotp).where(eq(authTotp.id, ID));
  return row?.lastStep ?? -1;
}

/** True when `step` was claimed: it is later than every step accepted before, on any instance. */
export async function claimTotpStep(db: Db, step: number): Promise<boolean> {
  const rows = await db
    .insert(authTotp)
    .values({ id: ID, lastStep: step })
    .onConflictDoUpdate({
      target: authTotp.id,
      set: { lastStep: step },
      setWhere: sql`${authTotp.lastStep} < ${step}`,
    })
    .returning({ lastStep: authTotp.lastStep });
  return rows.length === 1;
}
