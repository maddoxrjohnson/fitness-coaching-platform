import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import * as schema from "../../db/schema";
import { applyMigrations } from "../../db/migrate-sql";
import type { Db } from "../../db/types";
import type { QuestionField } from "./questionnaire";
import { assignTemplate, getClientTemplate, getLatestVersion, getVersion, listTemplates, saveTemplate } from "./questionnaire-store";
import { testPg } from "../../db/test-pg";

const f = (key: string, question: string, type: QuestionField["type"] = "text"): QuestionField => ({
  key,
  question,
  type,
  optional: false,
  min: type === "scale" ? 1 : null,
  max: type === "scale" ? 10 : null,
  units: [],
});

describe("questionnaire store", () => {
  const pg = testPg();
  const db = drizzle(pg, { schema });
  let clientId = "";

  beforeAll(async () => {
    await applyMigrations((s) => pg.exec(s));
    const [c] = await db.insert(schema.clients).values({ displayName: "Fictional Client", timezone: "America/New_York" }).returning();
    clientId = c.id;
  });

  const audits = (action: string) => db.select().from(schema.auditLog).where(eq(schema.auditLog.action, action));

  it("creates a template as version 1 and refuses a name another template has", async () => {
    const r = await saveTemplate(db, null, { name: "Standard", fields: [f("w", "Weight", "number"), f("s", "Sleep", "scale")] });
    expect(r).toMatchObject({ ok: true, version: 1, newVersion: true });
    expect(await saveTemplate(db, null, { name: "STANDARD", fields: [f("x", "X")] })).toMatchObject({ ok: false });
    expect(await audits("questionnaire.create")).toHaveLength(1);
  });

  it("saves changed questions as a new version, keeps old versions, and skips an unchanged save", async () => {
    const [t] = await listTemplates(db);
    const v1 = await getLatestVersion(db, t.id);
    const same = await saveTemplate(db, t.id, { name: "Standard", fields: v1!.fields });
    expect(same).toMatchObject({ ok: true, version: 1, newVersion: false });

    const r = await saveTemplate(db, t.id, { name: "Standard", fields: [f("w", "Average weight", "number"), f("n", "Notes")] });
    expect(r).toMatchObject({ ok: true, version: 2, newVersion: true });
    expect((await getVersion(db, v1!.versionId))!.fields.map((x) => x.question)).toEqual(["Weight", "Sleep"]);
    expect((await getLatestVersion(db, t.id))!.fields.map((x) => x.question)).toEqual(["Average weight", "Notes"]);
    const [audit] = await audits("questionnaire.save");
    expect(audit.meta).toEqual({ version: 2, newVersion: true, renamed: false, added: ["n"], removed: ["s"] });
  });

  it("renames in place without a new version, and refuses a rename onto another template's name", async () => {
    const [t] = await listTemplates(db);
    await saveTemplate(db, null, { name: "Prep", fields: [f("p", "Posing practice")] });
    const r = await saveTemplate(db, t.id, { name: "Standard weekly", fields: (await getLatestVersion(db, t.id))!.fields });
    expect(r).toMatchObject({ ok: true, version: 2, newVersion: false });
    expect(await saveTemplate(db, t.id, { name: "prep", fields: [f("w", "W", "number")] })).toMatchObject({ ok: false });
    expect((await listTemplates(db)).map((x) => [x.name, x.version, x.questionCount])).toEqual([
      ["Prep", 1, 1],
      ["Standard weekly", 2, 2],
    ]);
  });

  it("refuses to change the type of a question key used in any earlier version", async () => {
    const t = (await listTemplates(db)).find((x) => x.name === "Standard weekly")!;
    // "s" was a scale in version 1 and is gone from version 2.
    const r = await saveTemplate(db, t.id, { name: "Standard weekly", fields: [f("s", "Sleep notes")] });
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining("scale") });
    expect((await getLatestVersion(db, t.id))!.version).toBe(2);
  });

  it("refuses a changed scale range on an existing question, but not new bounds on a number", async () => {
    const t = await saveTemplate(db, null, { name: "Scales", fields: [f("e", "Energy", "scale"), f("w", "Weight", "number")] });
    if (!t.ok) throw new Error("setup");
    const narrower = { ...f("e", "Energy", "scale"), max: 5 };
    expect(await saveTemplate(db, t.templateId, { name: "Scales", fields: [narrower] })).toMatchObject({ ok: false, message: expect.stringContaining("1-10") });
    const bounded = { ...f("w", "Weight", "number"), min: 50, max: 700 };
    expect(await saveTemplate(db, t.templateId, { name: "Scales", fields: [f("e", "Energy", "scale"), bounded] })).toMatchObject({ ok: true, version: 2 });
  });

  it("returns the name-taken message when the unique index stops a racing save, and rethrows other errors", async () => {
    const failing = (cause: object) =>
      ({ transaction: async () => { throw Object.assign(new Error("insert failed"), { cause }); } }) as unknown as Db;
    const input = { name: "Racing", fields: [f("r", "Race")] };
    expect(await saveTemplate(failing({ code: "23505", constraint_name: "questionnaire_templates_name_lower_uq" }), null, input)).toMatchObject({
      ok: false,
      message: expect.stringContaining("already has that name"),
    });
    await expect(saveTemplate(failing({ code: "23505", constraint_name: "other_uq" }), null, input)).rejects.toThrow("insert failed");
    const wrapped = { message: "query failed", cause: { code: "23505", constraint: "questionnaire_templates_name_lower_uq" } };
    expect(await saveTemplate(failing(wrapped), null, input)).toMatchObject({ ok: false });
  });

  it("refuses a save from an older version than the latest, and writes nothing", async () => {
    const made = await saveTemplate(db, null, { name: "Stale tab", fields: [f("a", "First")] });
    if (!made.ok) throw new Error(made.message);
    const id = made.templateId;
    await saveTemplate(db, id, { name: "Stale tab", fields: [f("a", "First"), f("b", "Second")] }, 1);

    const stale = await saveTemplate(db, id, { name: "Old name", fields: [f("a", "First")] }, 1);
    expect(stale).toMatchObject({ ok: false });
    const latest = await getLatestVersion(db, id);
    expect(latest).toMatchObject({ version: 2, name: "Stale tab" });
    expect(latest!.fields.map((x) => x.key)).toEqual(["a", "b"]);
    expect(await saveTemplate(db, id, { name: "Stale tab", fields: latest!.fields }, 2)).toMatchObject({ ok: true, version: 2, newVersion: false });
  });

  it("refuses unknown templates", async () => {
    expect(await saveTemplate(db, "nope", { name: "A", fields: [f("a", "A")] })).toMatchObject({ ok: false });
    expect(await saveTemplate(db, crypto.randomUUID(), { name: "A", fields: [f("a", "A")] })).toMatchObject({ ok: false });
    expect(await getLatestVersion(db, crypto.randomUUID())).toBeNull();
    expect(await getVersion(db, "nope")).toBeNull();
  });

  it("assigns a template to a client, audits only real changes, and can remove it", async () => {
    expect(await getClientTemplate(db, clientId)).toBeNull();
    const t = (await listTemplates(db)).find((x) => x.name === "Standard weekly")!;
    expect(await assignTemplate(db, clientId, t.id)).toEqual({ ok: true });
    expect(await assignTemplate(db, clientId, t.id)).toEqual({ ok: true });
    expect(await getClientTemplate(db, clientId)).toMatchObject({ templateId: t.id, version: 2 });
    expect(await assignTemplate(db, clientId, crypto.randomUUID())).toMatchObject({ ok: false });
    expect(await assignTemplate(db, crypto.randomUUID(), t.id)).toMatchObject({ ok: false });
    expect(await assignTemplate(db, clientId, null)).toEqual({ ok: true });
    expect(await getClientTemplate(db, clientId)).toBeNull();
    expect((await audits("questionnaire.assign")).map((a) => a.meta)).toEqual([
      { before: null, after: t.id },
      { before: t.id, after: null },
    ]);
  });

  it("does not let a template with versions be deleted", async () => {
    const [t] = await listTemplates(db);
    await expect(db.delete(schema.questionnaireTemplates).where(eq(schema.questionnaireTemplates.id, t.id))).rejects.toThrow();
  });
});
