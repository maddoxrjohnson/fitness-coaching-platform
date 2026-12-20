import { eq } from "drizzle-orm";
import { clients } from "../../db/schema";
import type { Db } from "../../db/types";
import { planStillRuns } from "../billing/summary";
import { isCountedClient } from "../billing/waitlist";

/**
 * The stage an archived client reopens at: "paid" while a plan they paid for still runs, so they hold one of the
 * coach's spots (approved clients hold none, see site_capacity), else "approved". Also "approved" when another client
 * row with their email already holds a spot (someone who signed up again while archived), as spots are counted by row
 * and one person would take two.
 */
export async function reopenStage(db: Db, clientId: string, now: Date): Promise<"paid" | "approved"> {
  if (!(await planStillRuns(db, clientId, now))) return "approved";
  const [c] = await db.select({ email: clients.email }).from(clients).where(eq(clients.id, clientId));
  return c?.email && (await isCountedClient(db, c.email)) ? "approved" : "paid";
}
