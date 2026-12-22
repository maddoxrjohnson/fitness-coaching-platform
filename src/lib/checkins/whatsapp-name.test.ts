import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import * as schema from "../../db/schema";
import { applyMigrations } from "../../db/migrate-sql";
import type { Db } from "../../db/types";
import { setImportSettings } from "./import-settings";
import { cleanWhatsappName } from "./settings-forms";
import { NAME_IS_COACH, NAME_USED, getWhatsappName, isNameConflict, setWhatsappName } from "./whatsapp-name";
import { testPg } from "../../db/test-pg";

describe("cleanWhatsappName", () => {
  it("trims, collapses spaces and drops the marks WhatsApp adds", () => {
    expect(cleanWhatsappName("  Sam    Lee  ")).toBe("Sam Lee");
    expect(cleanWhatsappName("‎Sam Lee‏")).toBe("Sam Lee");
    expect(cleanWhatsappName("   ")).toBe("");
    expect(cleanWhatsappName(undefined)).toBe("");
    expect(cleanWhatsappName(42)).toBe("");
  });
});

describe("setWhatsappName", () => {
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let a: string;
  let b: string;
  beforeAll(async () => {
    const pg = testPg();
    await applyMigrations((s) => pg.exec(s));
    db = drizzle(pg, { schema });
    const rows = await db
      .insert(schema.clients)
      .values([
        { displayName: "A", timezone: "America/New_York" },
        { displayName: "B", timezone: "America/New_York" },
      ])
      .returning({ id: schema.clients.id });
    [a, b] = rows.map((r) => r.id);
  });

  const audits = () => db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "client.whatsapp_name"));

  it("saves a cleaned name, and records an audit row without the name", async () => {
    expect(await setWhatsappName(db, a, " ‎Sam   Lee ")).toEqual({ ok: true, changed: true, named: true });
    expect(await getWhatsappName(db, a)).toBe("Sam Lee");
    const rows = await audits();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ entityId: a, meta: { hadName: false, hasName: true } });
    expect(JSON.stringify(rows[0].meta)).not.toContain("Sam");
  });

  it("saving the same name again changes nothing", async () => {
    expect(await setWhatsappName(db, a, "Sam Lee")).toEqual({ ok: true, changed: false, named: true });
    expect(await audits()).toHaveLength(1);
  });

  it("refuses a name another client uses, ignoring case and spacing", async () => {
    expect(await setWhatsappName(db, b, "sam  LEE")).toEqual({ ok: false, errors: { whatsappName: NAME_USED } });
    expect(await getWhatsappName(db, b)).toBeNull();
    // A client can change the case of its own name.
    expect(await setWhatsappName(db, a, "SAM LEE")).toEqual({ ok: true, changed: true, named: true });
  });

  it("refuses an overlong name and a missing client", async () => {
    expect(await setWhatsappName(db, b, "x".repeat(101))).toMatchObject({ ok: false, errors: { whatsappName: expect.any(String) } });
    expect(await setWhatsappName(db, b, "x".repeat(100))).toEqual({ ok: true, changed: true, named: true });
    expect(await setWhatsappName(db, "nope", "Sam")).toMatchObject({ ok: false, message: expect.any(String) });
    expect(await setWhatsappName(db, "00000000-0000-4000-8000-000000000000", "Sam")).toMatchObject({ ok: false, message: expect.any(String) });
  });

  it("an empty name clears it", async () => {
    expect(await setWhatsappName(db, a, "  ")).toEqual({ ok: true, changed: true, named: false });
    expect(await getWhatsappName(db, a)).toBeNull();
    expect((await audits()).at(-1)).toMatchObject({ meta: { hadName: true, hasName: false } });
  });

  it("refuses one of the coach's own names, which the importer never matches", async () => {
    await setImportSettings(db, { phoneTimeZone: "America/New_York", dateOrder: "MDY", coachNames: ["Coach Robin"] });
    expect(await setWhatsappName(db, a, "coach  robin")).toEqual({ ok: false, errors: { whatsappName: NAME_IS_COACH } });
    expect(await getWhatsappName(db, a)).toBeNull();
  });
});

describe("setWhatsappName errors", () => {
  const client = "00000000-0000-4000-8000-000000000000";
  const failingDb = (err: unknown) => ({ transaction: async () => { throw err; } }) as unknown as Db;

  it("turns a unique-index race into the field error", async () => {
    const race = { message: "Failed query", cause: { code: "23505", constraint_name: "clients_whatsapp_name_lower_uq" } };
    expect(isNameConflict(race)).toBe(true);
    expect(isNameConflict({ code: "23505", constraint_name: "other_uq" })).toBe(false);
    expect(await setWhatsappName(failingDb(race), client, "Sam Lee")).toEqual({ ok: false, errors: { whatsappName: NAME_USED } });
  });

  it("never passes on a driver error that quotes the name", async () => {
    const leak = new Error('Failed query: update "clients" set "whatsapp_name" = $1 params: Sam Lee');
    const thrown = await setWhatsappName(failingDb(leak), client, "Sam Lee").catch((e: Error) => e);
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).not.toContain("Sam");
    expect((thrown as Error).cause).toBeUndefined();
  });

  it("setImportSettings does the same for the coach's names", async () => {
    const leak = new Error("Failed query params: Coach Robin");
    const thrown = await setImportSettings(failingDb(leak), { phoneTimeZone: "UTC", dateOrder: "MDY", coachNames: ["Coach Robin"] }).catch((e: Error) => e);
    expect((thrown as Error).message).not.toContain("Coach Robin");
    expect((thrown as Error).cause).toBeUndefined();
  });
});
