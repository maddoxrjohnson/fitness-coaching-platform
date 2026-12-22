import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import * as schema from "../../db/schema";
import { applyMigrations } from "../../db/migrate-sql";
import { testPg } from "../../db/test-pg";
import { addClient, validateNewClient } from "./add-client";

const good = { displayName: "  Sam   Lee ", timezone: "America/Chicago", startDate: "2026-11-02" };

describe("validateNewClient", () => {
  it("cleans the name and keeps the zone and date", () => {
    expect(validateNewClient(good)).toEqual({ ok: true, value: { displayName: "Sam Lee", timezone: "America/Chicago", startDate: "2026-11-02" } });
  });

  it("treats an empty start date as none", () => {
    const r = validateNewClient({ ...good, startDate: "" });
    expect(r.ok && r.value.startDate).toBeNull();
  });

  it("refuses a missing name, an unknown zone and a date that does not exist", () => {
    const r = validateNewClient({ displayName: "   ", timezone: "Mars/Olympus", startDate: "2026-02-31" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.errors).sort()).toEqual(["displayName", "startDate", "timezone"]);
  });

  it("refuses a start date whose year was typed with two digits, which a date box sends as the year 26", () => {
    expect(validateNewClient({ ...good, startDate: "0026-11-02" })).toEqual({ ok: false, errors: { startDate: "Pick a real date, or leave it empty" } });
  });

  it("refuses a name that is too long and values that are not text", () => {
    expect(validateNewClient({ ...good, displayName: "x".repeat(101) }).ok).toBe(false);
    expect(validateNewClient({ displayName: 42, timezone: null }).ok).toBe(false);
  });
});

describe("addClient", () => {
  let db: ReturnType<typeof drizzle<typeof schema>>;
  beforeAll(async () => {
    const pg = testPg();
    await applyMigrations((s) => pg.exec(s));
    db = drizzle(pg, { schema });
  });

  it("adds an active client and an audit row without the name", async () => {
    const id = await addClient(db, { displayName: "Sam Lee", timezone: "America/Chicago", startDate: null });
    const [c] = await db.select().from(schema.clients).where(eq(schema.clients.id, id));
    expect(c).toMatchObject({ displayName: "Sam Lee", timezone: "America/Chicago", startDate: null, status: "active" });
    const [a] = await db.select().from(schema.auditLog).where(eq(schema.auditLog.entityId, id));
    expect(a.action).toBe("client.add");
    expect(JSON.stringify(a)).not.toContain("Sam");
  });
});
