import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "../../db/schema";
import { applyMigrations } from "../../db/migrate-sql";
import { testPg } from "../../db/test-pg";
import { setContact, validateContact } from "./contact";

const GONE = "00000000-0000-4000-8000-000000000009";
const good = { displayName: "  Sam   Lee ", email: " Sam.Lee@Example.com ", phone: " (555) 555-0123 " };

describe("validateContact", () => {
  it("trims and cleans the name, email and phone", () => {
    expect(validateContact(good)).toEqual({ ok: true, value: { displayName: "Sam Lee", email: "sam.lee@example.com", phone: "(555) 555-0123" } });
  });

  it("treats an empty email and phone as none", () => {
    expect(validateContact({ displayName: "Sam", email: "  ", phone: "" })).toEqual({ ok: true, value: { displayName: "Sam", email: null, phone: null } });
    expect(validateContact({ displayName: "Sam" })).toEqual({ ok: true, value: { displayName: "Sam", email: null, phone: null } });
  });

  it("requires a name within the add-client limit", () => {
    expect(validateContact({ ...good, displayName: " " })).toMatchObject({ ok: false, errors: { displayName: expect.any(String) } });
    expect(validateContact({ ...good, displayName: "x".repeat(100) }).ok).toBe(true);
    expect(validateContact({ ...good, displayName: "x".repeat(101) })).toMatchObject({ ok: false, errors: { displayName: expect.any(String) } });
  });

  it("refuses an email or phone an application would refuse", () => {
    for (const email of ["sam", "sam@example", "sam @example.com", `${"x".repeat(250)}@example.com`]) {
      expect(validateContact({ ...good, email })).toMatchObject({ ok: false, errors: { email: expect.any(String) } });
    }
    for (const phone of ["12345", "555-CALL-NOW", "1".repeat(31)]) {
      expect(validateContact({ ...good, phone })).toMatchObject({ ok: false, errors: { phone: expect.any(String) } });
    }
  });
});

describe("setContact", () => {
  const pg = testPg();
  const db = drizzle(pg, { schema });
  let id: string;

  beforeAll(async () => {
    await applyMigrations((s) => pg.exec(s));
    [{ id }] = await db.insert(schema.clients).values({ displayName: "Fake Client", timezone: "America/New_York" }).returning({ id: schema.clients.id });
  });
  afterAll(() => pg.close());

  const row = async () => (await db.select().from(schema.clients).where(eq(schema.clients.id, id)))[0];
  const audits = () => db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "client.contact"));

  it("saves and clears the contact details, auditing only real changes without the values", async () => {
    expect(await setContact(db, id, good)).toEqual({ ok: true, changed: true });
    expect(await row()).toMatchObject({ displayName: "Sam Lee", email: "sam.lee@example.com", phone: "(555) 555-0123" });
    expect(await setContact(db, id, good)).toEqual({ ok: true, changed: false });
    expect(await setContact(db, id, { displayName: "Sam Lee", email: "", phone: "" })).toEqual({ ok: true, changed: true });
    expect(await row()).toMatchObject({ displayName: "Sam Lee", email: null, phone: null });
    const rows = await audits();
    expect(rows.map((r) => r.meta)).toEqual([
      { changed: ["displayName", "email", "phone"], hasEmail: true, hasPhone: true },
      { changed: ["email", "phone"], hasEmail: false, hasPhone: false },
    ]);
    // Only the fields that could hold a value: random UUIDs can contain "555".
    expect(JSON.stringify(rows.map((r) => [r.action, r.entity, r.meta]))).not.toMatch(/Sam|example|555/);
  });

  it("refuses bad input and a missing client without writing", async () => {
    expect(await setContact(db, id, { ...good, email: "nope" })).toMatchObject({ ok: false, errors: { email: expect.any(String) } });
    expect(await setContact(db, GONE, good)).toEqual({ ok: false, message: "That client no longer exists." });
    expect(await setContact(db, "not-a-uuid", good)).toEqual({ ok: false, message: "That client no longer exists." });
    expect(await audits()).toHaveLength(2);
  });
});
