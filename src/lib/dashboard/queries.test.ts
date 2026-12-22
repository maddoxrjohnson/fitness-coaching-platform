import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { applyMigrations } from "../../db/migrate-sql";
import * as schema from "../../db/schema";
import { testPg } from "../../db/test-pg";
import type { Db } from "../../db/types";
import { getClientDetail, markReviewed } from "./queries";

/** What an import saves while the lock waits for it; run once, just before the client is locked. */
const landing = vi.hoisted(() => ({ run: null as ((tx: Db) => Promise<void>) | null }));
vi.mock("../checkins/tray", async (original) => {
  const real = await original<typeof import("../checkins/tray")>();
  return {
    ...real,
    lockClient: async (tx: Db, clientId: string) => {
      const run = landing.run;
      landing.run = null;
      await run?.(tx);
      return real.lockClient(tx, clientId);
    },
  };
});

// All data here is made up.
describe("markReviewed", () => {
  const pg = testPg();
  const queries: string[] = [];
  const db = drizzle(pg, { schema, logger: { logQuery: (q) => void queries.push(q) } });
  const now = new Date("2026-11-03T12:00:00Z");
  let riley = "";
  let alex = "";

  const reviewed = async (clientId: string) =>
    (await db.select().from(schema.checkins).where(eq(schema.checkins.clientId, clientId)).orderBy(schema.checkins.week)).map((c) => c.reviewedAt?.toISOString() ?? null);
  const audits = async (clientId: string) => (await db.select().from(schema.auditLog).where(eq(schema.auditLog.entityId, clientId))).map((a) => [a.action, a.entity, a.meta]);

  const add = async (displayName: string) => {
    const [{ id }] = await db.insert(schema.clients).values({ displayName, timezone: "America/New_York" }).returning({ id: schema.clients.id });
    const sent = (day: string) => new Date(`2026-10-${day}T13:00:00Z`);
    await db.insert(schema.checkins).values([
      { clientId: id, week: 1, receivedAt: sent("12"), body: "", reviewedAt: sent("13") },
      { clientId: id, week: 2, receivedAt: sent("19"), body: "" },
      { clientId: id, week: 3, receivedAt: sent("26"), body: "" },
    ]);
    return id;
  };

  beforeAll(async () => {
    await applyMigrations((s) => pg.exec(s));
    riley = await add("Riley Example");
    alex = await add("Alex Sample");
  });

  it("marks nothing when its audit row cannot be saved", async () => {
    await db.execute(sql`create function no_audit() returns trigger language plpgsql as $$ begin raise exception 'audit refused'; end $$`);
    await db.execute(sql`create trigger no_audit before insert on audit_log for each row execute function no_audit()`);
    await expect(markReviewed(db, riley, now)).rejects.toThrow();
    await db.execute(sql`drop function no_audit() cascade`);
    expect(await reviewed(riley)).toEqual(["2026-10-13T13:00:00.000Z", null, null]);
  });

  it("marks every unreviewed check-in of the client with one audit row, then nothing more", async () => {
    expect(await markReviewed(db, riley, now)).toBe(2);
    expect(await reviewed(riley)).toEqual(["2026-10-13T13:00:00.000Z", now.toISOString(), now.toISOString()]);
    expect(await reviewed(alex)).toEqual(["2026-10-13T13:00:00.000Z", null, null]);
    expect(await audits(riley)).toEqual([["checkin.review", "client", { count: 2 }]]);

    expect(await markReviewed(db, riley, now)).toBe(0);
    expect(await audits(riley)).toHaveLength(1);
  });

  it("locks the client before its check-ins, the order an import takes them in, so the two cannot deadlock", async () => {
    queries.length = 0;
    await markReviewed(db, alex, now);
    const locks = queries.flatMap((q) => (q.endsWith("for update") ? [/from "(\w+)"/.exec(q)?.[1]] : q.startsWith("update") ? [/^update "(\w+)"/.exec(q)?.[1]] : []));
    expect(locks).toEqual(["clients", "checkins"]);
  });

  it("leaves what an import brought in while it waited for the lock: a new week, and a reviewed one with a new message", async () => {
    const jordan = await add("Jordan Example");
    landing.run = async (tx) => {
      await tx.insert(schema.checkins).values({ clientId: jordan, week: 4, receivedAt: now, body: "" });
      await tx.update(schema.checkins).set({ reviewedAt: null }).where(and(eq(schema.checkins.clientId, jordan), eq(schema.checkins.week, 1)));
    };
    expect(await markReviewed(db, jordan, now)).toBe(2);
    expect(await reviewed(jordan)).toEqual([null, now.toISOString(), now.toISOString(), null]);
  });

  it("does nothing for a client who no longer exists", async () => {
    expect(await markReviewed(db, "00000000-0000-4000-8000-000000000000", now)).toBe(0);
  });
});

describe("getClientDetail", () => {
  const pg = testPg();
  const db = drizzle(pg, { schema });
  beforeAll(() => applyMigrations((s) => pg.exec(s)));

  it("finds nobody for an id that is no uuid, or no client's, so the page is a 404 and not an error", async () => {
    for (const id of ["", "x", "-".repeat(36), "0".repeat(36), "00000000-0000-4000-8000-000000000009"]) expect(await getClientDetail(db, id), id).toBeNull();
  });
});
