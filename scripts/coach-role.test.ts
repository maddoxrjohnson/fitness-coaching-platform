import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../src/db/schema";
import { applyMigrations } from "../src/db/migrate-sql";
import { testPg } from "../src/db/test-pg";
import { createSignInQueue } from "../src/lib/auth/queue";
import { createRateLimiter } from "../src/lib/auth/rate-limit";
import { bumpSessionEpoch, getSessionEpoch, recordSignIn } from "../src/lib/auth/session-epoch";
import { claimTotpStep, lastTotpStep } from "../src/lib/auth/totp-replay";
import { forgetWrongCodeBelowAlert, getWrongCode, recordWrongCode } from "../src/lib/auth/wrong-code";
import { offerSpot } from "../src/lib/billing/offer";
import { addClient } from "../src/lib/clients/add-client";
import { hashIntakeToken } from "../src/lib/intake/token";
import { deleteClient } from "../src/lib/people/delete";
import type { PhotoStore } from "../src/lib/photos/store";
import { getStandardTextDefaults, setStandardTextDefaults } from "../src/lib/plan/standard-texts-defaults";
import { MASTER_STANDARD_TEXTS } from "../src/lib/plan/standard-texts-master";
import type { Pricing } from "../src/lib/site/pricing";
import { getPricing, savePricing } from "../src/lib/site/pricing-store";

// Checks the grants in coach-role.sql over every table in the catalog, and runs a few coach code paths as `coach_app`,
// so a missing grant fails here rather than on the hosted dashboard. Fictional people only: example.com addresses and
// 555 numbers.

const COACH_SQL = readFileSync("scripts/coach-role.sql", "utf8");
const NOW = new Date("2026-11-23T03:00:00Z");
const SAVED: Pricing = { currency: "USD", monthly: { perMonth: 200 }, upfront: { perMonth: 160, minMonths: 4 } };

let pg: PGlite;
let db: ReturnType<typeof drizzle<typeof schema>>;

/** Runs `fn` as coach_app, then goes back to the owner (PGlite's superuser) for set-up and checks. */
async function asCoach<T>(fn: () => Promise<T>): Promise<T> {
  await pg.exec("set role coach_app");
  try {
    return await fn();
  } finally {
    await pg.exec("reset role");
  }
}

/** Every table in public, read from the catalog, so a table a migration adds is checked without a change here. */
async function publicTables(): Promise<string[]> {
  const { rows } = await pg.query<{ name: string }>("select c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r', 'p') order by 1");
  return rows.map((r) => r.name);
}

/** What coach_app holds: its table, sequence and function privileges, and the default privileges naming it. */
async function holdings(): Promise<unknown[]> {
  const { rows } = await pg.query(
    `select 'rel' as kind, c.relname as name, a.privilege_type as priv
       from pg_class c cross join lateral aclexplode(c.relacl) a
       where a.grantee = 'coach_app'::regrole
     union all
     select 'fn', p.proname, a.privilege_type
       from pg_proc p cross join lateral aclexplode(p.proacl) a
       where a.grantee = 'coach_app'::regrole
     union all
     select 'schema', n.nspname, a.privilege_type
       from pg_namespace n cross join lateral aclexplode(n.nspacl) a
       where a.grantee = 'coach_app'::regrole
     union all
     select 'default', d.defaclobjtype::text, a.privilege_type
       from pg_default_acl d cross join lateral aclexplode(d.defaclacl) a
       where a.grantee = 'coach_app'::regrole
     order by 1, 2, 3`,
  );
  return rows;
}

/** Runs the script expecting a refusal matching `message`, then rolls back its open transaction. */
async function refuses(script: string, message: RegExp) {
  await expect(pg.exec(script)).rejects.toThrow(message);
  await pg.exec("rollback");
}

beforeAll(async () => {
  pg = testPg();
  await applyMigrations((s) => pg.exec(s));
  // drizzle-kit's own bookkeeping, as on Neon (applyMigrations does not make it).
  await pg.exec("create schema drizzle; create table drizzle.__drizzle_migrations (id serial primary key, hash text not null, created_at bigint)");
  // The role is made outside the SQL file (in Neon, with SQL), so the test makes it here.
  await pg.exec("create role coach_app nologin");
  await pg.exec(COACH_SQL);
  db = drizzle(pg, { schema });
});

beforeEach(() => {
  vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db"); // not the demo
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("coach_app grants", () => {
  it("has row access, and nothing more, on every table in public, and only appends to and reads the audit log and the sheet backups", async () => {
    const tables = await publicTables();
    expect(tables).toEqual(expect.arrayContaining(["clients", "checkins", "auth_throttle", "auth_totp", "coach_settings", "site_settings", "coach_alerts_sent"]));
    for (const t of tables) {
      const { rows } = await pg.query<Record<string, boolean>>(
        `select has_table_privilege('coach_app', $1, 'SELECT') as "select", has_table_privilege('coach_app', $1, 'INSERT') as "insert",
          has_table_privilege('coach_app', $1, 'UPDATE') as "update", has_table_privilege('coach_app', $1, 'DELETE') as "delete",
          has_table_privilege('coach_app', $1, 'TRUNCATE') as "truncate", has_table_privilege('coach_app', $1, 'REFERENCES') as "references",
          has_table_privilege('coach_app', $1, 'TRIGGER') as "trigger"`,
        [`public.${t}`],
      );
      const change = t !== "audit_log" && t !== "sheet_backups";
      expect(rows[0], t).toEqual({ select: true, insert: true, update: change, delete: change, truncate: false, references: false, trigger: false });
    }
  });

  it("uses the public schema but cannot create in it, and holds nothing on the drizzle schema", async () => {
    const { rows } = await pg.query<Record<string, boolean>>(
      `select has_schema_privilege('coach_app', 'public', 'USAGE') as public_usage, has_schema_privilege('coach_app', 'public', 'CREATE') as public_create,
        has_schema_privilege('coach_app', 'drizzle', 'USAGE') as drizzle_usage, has_schema_privilege('coach_app', 'drizzle', 'CREATE') as drizzle_create,
        has_table_privilege('coach_app', 'drizzle.__drizzle_migrations', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') as drizzle_table,
        has_sequence_privilege('coach_app', 'drizzle.__drizzle_migrations_id_seq', 'USAGE, SELECT, UPDATE') as drizzle_seq`,
    );
    expect(rows[0]).toEqual({ public_usage: true, public_create: false, drizzle_usage: false, drizzle_create: false, drizzle_table: false, drizzle_seq: false });
  });

  it("may call the five definer functions it uses", async () => {
    const { rows } = await pg.query<Record<string, boolean>>(
      `select has_function_privilege('coach_app', 'site_pricing()', 'EXECUTE') as pricing,
        has_function_privilege('coach_app', 'site_link_intake(uuid, timestamptz)', 'EXECUTE') as link,
        has_function_privilege('coach_app', 'site_purge_questions(timestamptz)', 'EXECUTE') as questions,
        has_function_privilege('coach_app', 'site_capacity()', 'EXECUTE') as capacity,
        has_function_privilege('coach_app', 'site_purge_waitlist(timestamptz, timestamptz)', 'EXECUTE') as waitlist`,
    );
    expect(rows[0]).toEqual({ pricing: true, link: true, questions: true, capacity: true, waitlist: true });
    expect(await asCoach(async () => (await pg.query<{ v: unknown }>("select site_capacity() as v")).rows[0].v)).toEqual({ full: false });
    expect(await asCoach(async () => (await pg.query<{ n: number }>("select site_purge_waitlist('-infinity', '-infinity') as n")).rows[0].n)).toBe(0);
    expect(await asCoach(async () => (await pg.query<{ ok: boolean }>("select site_link_intake(gen_random_uuid(), now()) as ok")).rows[0].ok)).toBe(false);
    expect(await asCoach(async () => (await pg.query<{ n: number }>("select site_purge_questions('-infinity') as n")).rows[0].n)).toBe(0);
  });

  it("cannot change the schema, truncate, take on a role or read the migrations table", async () => {
    const denied = [
      "create table coach_made (id int)",
      "alter table clients add column extra text",
      "drop table auth_totp",
      "create index coach_made_idx on clients (email)",
      "create function coach_made() returns int language sql as 'select 1'",
      "truncate clients",
      "truncate auth_throttle",
      "create trigger coach_made after insert on clients for each row execute function site_pricing()",
      "select * from drizzle.__drizzle_migrations",
      "insert into drizzle.__drizzle_migrations (hash) values ('x')",
      "create table drizzle.coach_made (id int)",
      "grant pg_read_all_data to coach_app",
      "create role coach_made",
      "update audit_log set action = 'x'",
      "delete from audit_log",
      "update sheet_backups set kind = 'convert'",
      "delete from sheet_backups",
    ];
    await asCoach(async () => {
      for (const q of denied) await expect(pg.query(q), q).rejects.toMatchObject({ code: "42501" });
    });
  });

  it("has only SELECT and INSERT on sheet_backups when 0034 runs after coach-role.sql, as on trial and production", async () => {
    // Those branches have the role and its default privileges before 0034, and coach-role.sql is not rerun for it.
    const branch = testPg();
    const run = async (file: string) => {
      for (const stmt of readFileSync(join("drizzle", file), "utf8").split("--> statement-breakpoint")) if (stmt.trim()) await branch.exec(stmt);
    };
    const files = readdirSync("drizzle").filter((f) => f.endsWith(".sql")).sort();
    for (const f of files.filter((f) => f < "0034")) await run(f);
    await branch.exec("create schema drizzle; create table drizzle.__drizzle_migrations (id serial primary key, hash text not null, created_at bigint)");
    await branch.exec("create role coach_app nologin");
    await branch.exec(COACH_SQL);
    await run(files.find((f) => f.startsWith("0034"))!);
    const { rows } = await branch.query<Record<string, boolean>>(
      `select has_table_privilege('coach_app', 'sheet_backups', 'SELECT') as "select", has_table_privilege('coach_app', 'sheet_backups', 'INSERT') as "insert",
        has_table_privilege('coach_app', 'sheet_backups', 'UPDATE') as "update", has_table_privilege('coach_app', 'sheet_backups', 'DELETE') as "delete"`,
    );
    expect(rows[0]).toEqual({ select: true, insert: true, update: false, delete: false });
  });

  it("gets row access to a table and sequence the owner makes later, without a rerun", async () => {
    await pg.exec("create table later_table (id serial primary key, note text)");
    try {
      const { rows } = await pg.query<Record<string, boolean>>(
        `select has_table_privilege('coach_app', 'later_table', 'SELECT, INSERT, UPDATE, DELETE') as dml,
          has_table_privilege('coach_app', 'later_table', 'TRUNCATE') as truncate,
          has_sequence_privilege('coach_app', 'later_table_id_seq', 'USAGE') as seq,
          has_sequence_privilege('coach_app', 'later_table_id_seq', 'UPDATE') as setval`,
      );
      expect(rows[0]).toEqual({ dml: true, truncate: false, seq: true, setval: false });
      await asCoach(async () => {
        await pg.exec("insert into later_table (note) values ('a')");
        await pg.exec("update later_table set note = 'b'");
        expect((await pg.query("select * from later_table")).rows).toHaveLength(1);
        await pg.exec("delete from later_table");
      });
    } finally {
      await pg.exec("drop table later_table");
    }
  });

  it("reruns cleanly to the same grants, taking away one no longer listed", async () => {
    const before = await holdings();
    expect(before.length).toBeGreaterThan(0);
    await pg.exec("grant truncate on clients to coach_app; grant create on schema public to coach_app; grant usage on schema drizzle to coach_app");
    await pg.exec("alter default privileges in schema public grant truncate on tables to coach_app");
    await pg.exec(COACH_SQL);
    expect(await holdings()).toEqual(before);
    await pg.exec(COACH_SQL);
    expect(await holdings()).toEqual(before);
  });

  it("closes a PUBLIC grant on its definer functions when rerun", async () => {
    await pg.exec(
      "grant execute on function site_pricing() to public; grant execute on function site_link_intake(uuid, timestamptz) to public; grant execute on function site_purge_questions(timestamptz) to public; grant execute on function site_capacity() to public; grant execute on function site_purge_waitlist(timestamptz, timestamptz) to public",
    );
    await pg.exec(COACH_SQL);
    await pg.exec("create role someone_else nologin");
    try {
      await pg.exec("set role someone_else");
      await expect(pg.query("select site_pricing()")).rejects.toMatchObject({ code: "42501" });
      await expect(pg.query("select site_link_intake(gen_random_uuid(), now())")).rejects.toMatchObject({ code: "42501" });
      await expect(pg.query("select site_purge_questions(now())")).rejects.toMatchObject({ code: "42501" });
      await expect(pg.query("select site_capacity()")).rejects.toMatchObject({ code: "42501" });
      await expect(pg.query("select site_purge_waitlist(now(), now())")).rejects.toMatchObject({ code: "42501" });
    } finally {
      await pg.exec("reset role");
      await pg.exec("drop role someone_else");
    }
  });

  it("sets the role's time limits", async () => {
    const { rows } = await pg.query<{ rolconfig: string[] }>("select rolconfig from pg_roles where rolname = 'coach_app'");
    expect(rows[0].rolconfig).toEqual(expect.arrayContaining(["statement_timeout=60s", "idle_in_transaction_session_timeout=60s", "lock_timeout=15s"]));
    expect(rows[0].rolconfig.some((c) => c.startsWith("idle_session_timeout"))).toBe(false);
  });

  it("refuses a missing role", async () => {
    await refuses(COACH_SQL.replaceAll("coach_app", "coach_nobody"), /role coach_nobody does not exist/);
  });

  it("refuses a role that can make roles, or a superuser", async () => {
    for (const attr of ["createrole", "superuser"]) {
      await pg.exec(`alter role coach_app ${attr}`);
      try {
        await refuses(COACH_SQL, /must not be a superuser or have CREATEROLE/);
      } finally {
        await pg.exec(`alter role coach_app no${attr}`);
      }
    }
  });

  it("refuses a role that holds another role, like Neon's console roles", async () => {
    await pg.exec("grant pg_read_all_data to coach_app");
    try {
      await refuses(COACH_SQL, /holds other roles \(pg_read_all_data\)/);
    } finally {
      await pg.exec("revoke pg_read_all_data from coach_app");
    }
  });

  it("refuses a role that owns a table", async () => {
    await pg.exec("create table owned_elsewhere (id int); alter table owned_elsewhere owner to coach_app");
    try {
      await refuses(COACH_SQL, /owns tables, functions or schemas/);
    } finally {
      await pg.exec("drop table owned_elsewhere");
    }
  });

  it("refuses when PUBLIC may create in schema public, rolling the whole file back", async () => {
    const before = await holdings();
    await pg.exec("grant create on schema public to public");
    try {
      await refuses(COACH_SQL, /coach_app can create in schema public/);
    } finally {
      await pg.exec("revoke create on schema public from public");
    }
    expect(await holdings()).toEqual(before);
  });

  it("refuses when the role owns the database", async () => {
    const { o: owner, d: name } = (await pg.query<{ o: string; d: string }>("select pg_get_userbyid(datdba) as o, current_database() as d from pg_database where datname = current_database()")).rows[0];
    await pg.exec(`alter database "${name}" owner to coach_app`);
    try {
      await refuses(COACH_SQL, /coach_app owns this database/);
    } finally {
      await pg.exec(`alter database "${name}" owner to "${owner}"`);
    }
  });

  it("refuses when the role may create schemas in the database", async () => {
    const name = (await pg.query<{ d: string }>("select current_database() as d")).rows[0].d;
    await pg.exec(`grant create on database "${name}" to coach_app`);
    try {
      await refuses(COACH_SQL, /coach_app may create schemas in this database/);
    } finally {
      await pg.exec(`revoke create on database "${name}" from coach_app`);
    }
  });
});

describe("coach code paths as coach_app", () => {
  it("writes and reads audit rows", async () => {
    await asCoach(async () => {
      await db.insert(schema.auditLog).values({ action: "test.coach", entity: "client" });
      expect(await db.select({ id: schema.auditLog.id }).from(schema.auditLog).where(eq(schema.auditLog.action, "test.coach"))).toHaveLength(1);
    });
  });

  it("is not held by the site role's waitlist guard: it offers a spot and deletes an entry", async () => {
    await asCoach(async () => {
      const [w] = await db
        .insert(schema.checkouts)
        .values({ name: "Jordan Test", email: "jordan@example.com", phone: "(555) 555-0100", timezone: "UTC", plan: "upfront", months: 4, amountCents: 64000, currency: "USD", status: "waitlist", intakeNeeded: true, waitlistedAt: NOW })
        .returning({ id: schema.checkouts.id });
      await db.update(schema.checkouts).set({ offerTokenHash: "h", offeredAt: NOW }).where(eq(schema.checkouts.id, w.id));
      await db.delete(schema.checkouts).where(eq(schema.checkouts.id, w.id));
    });
    expect(await db.select().from(schema.checkouts)).toEqual([]);
  });

  it("offers a spot through offerSpot, replacing an earlier link, with an audit row", async () => {
    const [w] = await db
      .insert(schema.checkouts)
      .values({ name: "Jordan Test", email: "jordan@example.com", phone: "(555) 555-0100", timezone: "UTC", plan: "upfront", months: 4, amountCents: 64000, currency: "USD", status: "waitlist", intakeNeeded: true, waitlistedAt: NOW })
      .returning({ id: schema.checkouts.id });
    await db.insert(schema.intakes).values({ checkoutId: w.id, formVersion: 1, answers: {}, checkinWeekday: 1, waiverVersion: 1, waiverSha256: "x", signedName: "Jordan Test", signedAt: NOW });
    const first = await asCoach(() => offerSpot(db, w.id));
    const second = await asCoach(() => offerSpot(db, w.id));
    expect(first.ok && second.ok && first.token !== second.token).toBe(true);
    const [row] = await db.select({ hash: schema.checkouts.offerTokenHash, at: schema.checkouts.offeredAt }).from(schema.checkouts).where(eq(schema.checkouts.id, w.id));
    expect(row.hash).toBe(second.ok ? hashIntakeToken(second.token) : null);
    expect(row.at).toBeInstanceOf(Date);
    expect(await db.select({ id: schema.auditLog.entityId }).from(schema.auditLog).where(eq(schema.auditLog.action, "waitlist.offer"))).toEqual([{ id: w.id }, { id: w.id }]);
    await db.delete(schema.checkouts).where(eq(schema.checkouts.id, w.id));
  });

  it("is not held by the site role's paid-checkout guard, nor is a client delete setting a checkout's client to null", async () => {
    const [client] = await db.insert(schema.clients).values({ displayName: "Avery Test", timezone: "UTC" }).returning({ id: schema.clients.id });
    const [co] = await db
      .insert(schema.checkouts)
      .values({ name: "Avery Test", email: "avery@example.com", phone: "(555) 555-0100", timezone: "UTC", plan: "upfront", months: 4, amountCents: 64000, currency: "USD", status: "paid", clientId: client.id, paidAt: NOW })
      .returning({ id: schema.checkouts.id });
    try {
      await asCoach(async () => {
        await db.update(schema.checkouts).set({ status: "open", paidAt: null }).where(eq(schema.checkouts.id, co.id));
        await db.update(schema.checkouts).set({ status: "paid", paidAt: NOW }).where(eq(schema.checkouts.id, co.id));
        await db.delete(schema.clients).where(eq(schema.clients.id, client.id));
      });
      const [row] = await db.select().from(schema.checkouts).where(eq(schema.checkouts.id, co.id));
      expect(row).toMatchObject({ status: "paid", clientId: null });
    } finally {
      await db.delete(schema.checkouts).where(eq(schema.checkouts.id, co.id));
    }
  });

  it("saves and reads the prices, through site_pricing", async () => {
    expect(await asCoach(() => savePricing(db, SAVED))).toBe(true);
    expect(await asCoach(() => getPricing(db))).toEqual(SAVED);
  });

  it("saves and reads the standard-text defaults", async () => {
    const next = structuredClone(MASTER_STANDARD_TEXTS);
    next.expectations[0] = "Test expectation one.";
    expect(await asCoach(() => setStandardTextDefaults(db, next, NOW))).toEqual({ ok: true, changed: true });
    expect((await asCoach(() => getStandardTextDefaults(db))).expectations[0]).toBe("Test expectation one.");
  });

  it("counts, prunes and resets sign-in attempts, and claims a TOTP step once", async () => {
    const limiter = createRateLimiter(db, { perKey: 2, secret: "test-secret-not-real", now: () => NOW.getTime() });
    const out = await asCoach(async () => {
      const r = [await limiter.attempt("203.0.113.5"), await limiter.attempt("203.0.113.5"), await limiter.attempt("203.0.113.5")];
      await limiter.reset("203.0.113.5");
      r.push(await limiter.attempt("203.0.113.5"));
      return r;
    });
    expect(out).toEqual(["ok", "ok", "locked", "ok"]);
    expect(await asCoach(() => claimTotpStep(db, 100))).toBe(true);
    expect(await asCoach(() => claimTotpStep(db, 100))).toBe(false);
    expect(await asCoach(() => lastTotpStep(db))).toBe(100);
  });

  it("claims a sign-in queue slot and takes back a refused attempt", async () => {
    const limiter = createRateLimiter(db, { secret: "test-secret-not-real" });
    const out = await asCoach(async () => {
      await limiter.attempt("203.0.113.6");
      return [await createSignInQueue(db).claim(), await limiter.refund("203.0.113.6")];
    });
    expect(out).toEqual([0, true]);
  });

  it("moves the session epoch on, records sign-ins, and counts and forgets wrong codes", async () => {
    const epoch = await asCoach(async () => {
      await bumpSessionEpoch(db, NOW);
      await recordSignIn(db, NOW);
      return getSessionEpoch(db);
    });
    expect(epoch).toBeGreaterThanOrEqual(1);
    await asCoach(async () => {
      await recordWrongCode(db, NOW);
      await recordWrongCode(db, NOW);
    });
    expect((await asCoach(() => getWrongCode(db)))?.count).toBe(2);
    await asCoach(() => forgetWrongCodeBelowAlert(db));
    expect(await asCoach(() => getWrongCode(db))).toBeNull();
  });

  it("adds a client and deletes them, taking the per-email advisory lock", async () => {
    const removed: string[] = [];
    const fakeStore = { remove: async (ref: { sha256: string }) => (removed.push(ref.sha256), true) } as unknown as PhotoStore;
    const result = await asCoach(async () => {
      const id = await addClient(db, { displayName: "Avery Test", timezone: "America/Chicago", startDate: "2026-11-02" });
      await db.update(schema.clients).set({ email: "avery@example.com", phone: "(555) 555-0100" }).where(eq(schema.clients.id, id));
      // A conversion backup goes with the client through the cascade, which needs no DELETE on it.
      await db.insert(schema.sheetBackups).values({ clientId: id, kind: "convert", data: {} });
      return deleteClient(db, id, "Avery Test", { photoStore: async () => fakeStore, backupDir: "/nonexistent/coach-role-test" }, NOW);
    });
    expect(result).toMatchObject({ ok: true, leftovers: { photoFilesRemoved: 0, backupsRemoved: 0, notRemoved: 0 } });
    expect(removed).toEqual([]);
    expect(await db.select().from(schema.clients)).toHaveLength(0);
    expect(await db.select().from(schema.sheetBackups)).toHaveLength(0);
  });
});
