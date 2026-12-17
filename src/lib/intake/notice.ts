import { and, countDistinct, eq, isNotNull, isNull, min } from "drizzle-orm";
import { clients, intakes } from "../../db/schema";
import type { Db } from "../../db/types";

/** How many clients the "New intake" banner names; the rest are counted. */
export const MAX_NAMED_INTAKES = 5;

export type NewIntakes = {
  /** Up to MAX_NAMED_INTAKES clients, the longest waiting first. */
  named: { id: string; name: string }[];
  /** Every client with an unread intake. */
  total: number;
};

/**
 * Clients with an intake the coach has not marked read. Only intakes linked to a client count, so a bank payer shows
 * once their payment has settled, not while it is pending.
 */
export async function newIntakes(db: Db): Promise<NewIntakes> {
  const unread = and(isNotNull(intakes.clientId), isNull(intakes.seenAt));
  const named = await db
    .select({ id: clients.id, name: clients.displayName })
    .from(intakes)
    .innerJoin(clients, eq(clients.id, intakes.clientId))
    .where(unread)
    .groupBy(clients.id, clients.displayName)
    .orderBy(min(intakes.submittedAt), clients.displayName)
    .limit(MAX_NAMED_INTAKES);
  const [row] = await db.select({ n: countDistinct(intakes.clientId) }).from(intakes).where(unread);
  return { named, total: row?.n ?? 0 };
}
