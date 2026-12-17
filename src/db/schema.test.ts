import { readFileSync } from "node:fs";
import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { testPg } from "./test-pg";

let db: PGlite;

beforeAll(async () => {
  db = testPg();
  const sql = readFileSync("drizzle/0000_init.sql", "utf8");
  for (const stmt of sql.split("--> statement-breakpoint")) {
    if (stmt.trim()) await db.exec(stmt);
  }
});

const newClient = async (name = "Test Client") => {
  const r = await db.query<{ id: string }>(
    `insert into clients (display_name, timezone, checkin_weekday) values ($1, 'America/New_York', 1) returning id`,
    [name],
  );
  return r.rows[0].id;
};

describe("schema", () => {
  it("defaults a new client to applied, unlapsed, with a private (unshared) sheet", async () => {
    const id = await newClient();
    const r = await db.query<{ status: string; billing_lapsed: boolean; sheet_shared_at: string | null }>(
      `select status, billing_lapsed, sheet_shared_at from clients where id = $1`,
      [id],
    );
    expect(r.rows[0]).toEqual({ status: "applied", billing_lapsed: false, sheet_shared_at: null });
  });

  it("rejects an unknown client status", async () => {
    await expect(
      db.query(`insert into clients (display_name, timezone, checkin_weekday, status) values ('x','UTC',1,'bogus')`),
    ).rejects.toThrow();
  });

  it("enforces one plan version number per client and records field-level changes", async () => {
    const id = await newClient();
    const v = await db.query<{ id: string }>(
      `insert into plan_versions (client_id, version, data) values ($1, 1, '{"targets":{"high":{"protein":200}}}') returning id`,
      [id],
    );
    await expect(
      db.query(`insert into plan_versions (client_id, version, data) values ($1, 1, '{}')`, [id]),
    ).rejects.toThrow();
    await db.query(
      `insert into plan_changes (client_id, plan_version_id, field_path, old_value, new_value, reason)
       values ($1, $2, 'targets.high.protein', '190', '200', 'weekly stall')`,
      [id, v.rows[0].id],
    );
    const c = await db.query<{ field_path: string; new_value: number }>(
      `select field_path, new_value from plan_changes where client_id = $1`,
      [id],
    );
    expect(c.rows).toEqual([{ field_path: "targets.high.protein", new_value: 200 }]);
  });

  it("makes food names unique ignoring case, like Excel MATCH", async () => {
    await db.query(`insert into foods (name) values ('Test Rice')`);
    await expect(db.query(`insert into foods (name) values ('TEST RICE')`)).rejects.toThrow();
  });

  it("cascades plan data when a client is deleted", async () => {
    const id = await newClient();
    await db.query(`insert into plan_versions (client_id, version, data) values ($1, 1, '{}')`, [id]);
    await db.query(`delete from clients where id = $1`, [id]);
    const r = await db.query(`select 1 from plan_versions where client_id = $1`, [id]);
    expect(r.rows).toHaveLength(0);
  });
});

describe("migration 0006 (check-in schedules)", () => {
  it("turns each client's weekday into a once-a-week schedule from the earlier of their start and creation dates", async () => {
    const pg = testPg();
    const run = async (file: string) => {
      for (const stmt of readFileSync(`drizzle/${file}`, "utf8").split("--> statement-breakpoint")) {
        if (stmt.trim()) await pg.exec(stmt);
      }
    };
    for (const f of ["0000_init.sql", "0001_checkins.sql", "0002_seasonings.sql", "0003_applications.sql", "0004_site_settings.sql", "0005_sheet_written.sql"]) {
      await run(f);
    }
    await pg.query(
      `insert into clients (display_name, timezone, checkin_weekday, start_date, created_at) values
       ('Started', 'America/New_York', 2, '2026-09-08', '2026-09-20T12:00:00Z'),
       ('Created first', 'America/New_York', 4, '2026-09-08', '2026-08-01T12:00:00Z'),
       ('Not started', 'UTC', 0, null, '2026-08-02T12:00:00Z')`,
    );
    await run("0006_checkin_schedules.sql");

    const r = await pg.query<{ display_name: string; effective_from: string; days: number[]; main_weekday: number; per_day: number; photo_gap_minutes: number; deadline_hour: number }>(
      `select c.display_name, s.effective_from::text, s.days, s.main_weekday, s.per_day, s.photo_gap_minutes, s.deadline_hour
       from checkin_schedules s join clients c on c.id = s.client_id order by c.display_name`,
    );
    expect(r.rows).toEqual([
      { display_name: "Created first", effective_from: "2026-08-01", days: [4], main_weekday: 4, per_day: 1, photo_gap_minutes: 180, deadline_hour: 12 },
      { display_name: "Not started", effective_from: "2026-08-02", days: [0], main_weekday: 0, per_day: 1, photo_gap_minutes: 180, deadline_hour: 12 },
      { display_name: "Started", effective_from: "2026-09-08", days: [2], main_weekday: 2, per_day: 1, photo_gap_minutes: 180, deadline_hour: 12 },
    ]);
    const cols = await pg.query<{ column_name: string }>(`select column_name from information_schema.columns where table_name = 'clients'`);
    const names = cols.rows.map((c) => c.column_name);
    expect(names).not.toContain("checkin_weekday");
    expect(names).toContain("export_covered_until");
  });
});
