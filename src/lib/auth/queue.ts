import { sql } from "drizzle-orm";
import { type Db, rowsOf } from "../../db/types";

/**
 * The sign-in queue for when the throttle reports pressure (many addresses guessing at once): attempts are checked
 * one at a time across every server instance, `spacingMs` apart. The next free slot is one row in auth_throttle (key
 * `slot`, its window_start holding the slot's time). An attempt claims a slot with one atomic upsert and then waits
 * for it outside the database, so no connection or transaction is held while it waits. When the next slot is more
 * than `maxWaitMs` away the queue is full: the claim fails at once and the caller refuses the attempt without
 * checking anything, so a flood cannot push the queue (and the coach's own attempt) further out than that.
 *
 * Times come from the database's clock, so instances whose clocks differ still space their checks apart. The row
 * needs no clean-up: one whose time has passed means an empty queue, and the throttle's prune may delete it.
 */

const SLOT_KEY = "slot";

export type SignInQueue = {
  /** Milliseconds to wait before checking this attempt, or null when the queue is full. */
  claim(): Promise<number | null>;
};

export function createSignInQueue(db: Db, { spacingMs = 1000, maxWaitMs = 10_000 }: { spacingMs?: number; maxWaitMs?: number } = {}): SignInQueue {
  const spacing = sql`${`${spacingMs} milliseconds`}::interval`;
  const maxWait = sql`${`${maxWaitMs} milliseconds`}::interval`;
  return {
    async claim() {
      // The first attempt after a quiet spell goes now; each later one takes the slot after the last one claimed.
      const res = await db.execute(sql`
        insert into auth_throttle as t (key, failures, window_start) values (${SLOT_KEY}, 0, now())
        on conflict (key) do update set window_start = greatest(t.window_start + ${spacing}, now())
          where t.window_start + ${spacing} <= now() + ${maxWait}
        returning greatest(extract(epoch from (t.window_start - now())) * 1000, 0)::float8 as wait_ms`);
      const [row] = rowsOf<{ wait_ms: number | string }>(res);
      return row ? Number(row.wait_ms) : null;
    },
  };
}
