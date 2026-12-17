import { and, asc, desc, eq, ne, sql } from "drizzle-orm";
import type { Db } from "../../db/types";
import { auditLog, clients, questionnaireTemplateVersions, questionnaireTemplates } from "../../db/schema";
import type { QuestionField, TemplateInput } from "./questionnaire";

export type TemplateVersion = { templateId: string; versionId: string; version: number; name: string; fields: QuestionField[] };
export type TemplateSummary = { id: string; name: string; version: number; questionCount: number };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const asFields = (v: unknown) => v as QuestionField[];

/** Field lists compared in a fixed order (jsonb does not keep object key order). */
const sameQuestions = (a: readonly QuestionField[], b: readonly QuestionField[]) => {
  const canon = (fs: readonly QuestionField[]) =>
    JSON.stringify(fs.map((f) => [f.key, f.question, f.type, f.optional, f.min, f.max, f.units]));
  return canon(a) === canon(b);
};

/** Every template with its latest version, by name. */
export async function listTemplates(db: Db): Promise<TemplateSummary[]> {
  const rows = await db
    .selectDistinctOn([questionnaireTemplateVersions.templateId], {
      id: questionnaireTemplates.id,
      name: questionnaireTemplates.name,
      version: questionnaireTemplateVersions.version,
      fields: questionnaireTemplateVersions.fields,
    })
    .from(questionnaireTemplateVersions)
    .innerJoin(questionnaireTemplates, eq(questionnaireTemplates.id, questionnaireTemplateVersions.templateId))
    .orderBy(questionnaireTemplateVersions.templateId, desc(questionnaireTemplateVersions.version));
  return rows
    .map((r) => ({ id: r.id, name: r.name, version: r.version, questionCount: asFields(r.fields).length }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The latest version of a template, or null if there is no such template. */
export async function getLatestVersion(db: Db, templateId: string): Promise<TemplateVersion | null> {
  if (!UUID.test(templateId)) return null;
  const [row] = await db
    .select({
      templateId: questionnaireTemplates.id,
      versionId: questionnaireTemplateVersions.id,
      version: questionnaireTemplateVersions.version,
      name: questionnaireTemplates.name,
      fields: questionnaireTemplateVersions.fields,
    })
    .from(questionnaireTemplateVersions)
    .innerJoin(questionnaireTemplates, eq(questionnaireTemplates.id, questionnaireTemplateVersions.templateId))
    .where(eq(questionnaireTemplateVersions.templateId, templateId))
    .orderBy(desc(questionnaireTemplateVersions.version))
    .limit(1);
  return row ? { ...row, fields: asFields(row.fields) } : null;
}

/** One exact version (what a check-in was filled with), or null. */
export async function getVersion(db: Db, versionId: string): Promise<TemplateVersion | null> {
  if (!UUID.test(versionId)) return null;
  const [row] = await db
    .select({
      templateId: questionnaireTemplates.id,
      versionId: questionnaireTemplateVersions.id,
      version: questionnaireTemplateVersions.version,
      name: questionnaireTemplates.name,
      fields: questionnaireTemplateVersions.fields,
    })
    .from(questionnaireTemplateVersions)
    .innerJoin(questionnaireTemplates, eq(questionnaireTemplates.id, questionnaireTemplateVersions.templateId))
    .where(eq(questionnaireTemplateVersions.id, versionId));
  return row ? { ...row, fields: asFields(row.fields) } : null;
}

/** The latest version of the client's assigned template, or null when none is assigned. */
export async function getClientTemplate(db: Db, clientId: string): Promise<TemplateVersion | null> {
  if (!UUID.test(clientId)) return null;
  const [client] = await db
    .select({ templateId: clients.questionnaireTemplateId })
    .from(clients)
    .where(eq(clients.id, clientId));
  return client?.templateId ? getLatestVersion(db, client.templateId) : null;
}

type SaveResult =
  | { ok: true; templateId: string; version: number; newVersion: boolean }
  | { ok: false; message: string };

const NAME_TAKEN = "Another template already has that name.";

/**
 * Saves a validated template: `templateId` null makes a new template (version 1); otherwise the questions are
 * saved as the next version if they changed, and a new name is saved in place. Earlier versions are never
 * touched. A question keeps its type (and a scale its range) for good, so answers stay comparable; a number's
 * units are only spellings of one unit, which the coach keeps consistent.
 * The template row is locked first, so two saves of one template run one after the other. `baseVersion` is the
 * version the coach was editing: a save from an older one is refused, so a stale tab cannot drop newer questions.
 */
export async function saveTemplate(db: Db, templateId: string | null, input: TemplateInput, baseVersion?: number | null): Promise<SaveResult> {
  try {
    return await saveTemplateOnce(db, templateId, input, baseVersion ?? null);
  } catch (e) {
    // Two saves of the same new name at once: the unique index stops the second.
    if (isNameConflict(e)) return { ok: false, message: NAME_TAKEN };
    throw e;
  }
}

/** True for a unique violation of the template-name index (drizzle may wrap the driver error). */
function isNameConflict(e: unknown): boolean {
  type Err = { code?: string; constraint_name?: string; constraint?: string; message?: string; cause?: unknown };
  for (let err = e as Err | undefined, i = 0; err && i < 3; err = err.cause as Err | undefined, i++) {
    if (err.code === "23505" && `${err.constraint_name ?? err.constraint ?? err.message ?? ""}`.includes("questionnaire_templates_name_lower_uq"))
      return true;
  }
  return false;
}

async function saveTemplateOnce(db: Db, templateId: string | null, input: TemplateInput, baseVersion: number | null): Promise<SaveResult> {
  if (templateId !== null && !UUID.test(templateId)) return { ok: false, message: "That template no longer exists." };
  const fields = input.fields.map((f) => ({ ...f, units: [...f.units] }));
  return db.transaction(async (tx): Promise<SaveResult> => {
    const nameClash = async (exceptId: string | null) => {
      const where = sql`lower(${questionnaireTemplates.name}) = lower(${input.name})`;
      const [hit] = await tx
        .select({ id: questionnaireTemplates.id })
        .from(questionnaireTemplates)
        .where(exceptId ? and(where, ne(questionnaireTemplates.id, exceptId)) : where);
      return hit !== undefined;
    };

    if (templateId === null) {
      if (await nameClash(null)) return { ok: false, message: NAME_TAKEN };
      const [t] = await tx.insert(questionnaireTemplates).values({ name: input.name }).returning({ id: questionnaireTemplates.id });
      await tx.insert(questionnaireTemplateVersions).values({ templateId: t.id, version: 1, fields });
      await tx.insert(auditLog).values({
        action: "questionnaire.create",
        entity: "questionnaire_template",
        entityId: t.id,
        meta: { version: 1, keys: fields.map((f) => f.key) },
      });
      return { ok: true, templateId: t.id, version: 1, newVersion: true };
    }

    const [t] = await tx
      .select({ id: questionnaireTemplates.id, name: questionnaireTemplates.name })
      .from(questionnaireTemplates)
      .where(eq(questionnaireTemplates.id, templateId))
      .for("update");
    if (!t) return { ok: false, message: "That template no longer exists." };
    if (input.name !== t.name && (await nameClash(t.id))) return { ok: false, message: NAME_TAKEN };

    const versions = await tx
      .select({ version: questionnaireTemplateVersions.version, fields: questionnaireTemplateVersions.fields })
      .from(questionnaireTemplateVersions)
      .where(eq(questionnaireTemplateVersions.templateId, t.id))
      .orderBy(asc(questionnaireTemplateVersions.version));
    if (baseVersion !== null && versions.at(-1)?.version !== baseVersion)
      return { ok: false, message: "This template was saved somewhere else since you opened it. Nothing was saved; reload the page to see the latest version." };
    // Answers are compared and charted by key, so a key keeps its type, and a scale keeps its range, for good.
    const earlier = new Map<string, QuestionField>();
    for (const v of versions) for (const f of asFields(v.fields)) earlier.set(f.key, f);
    for (const f of fields) {
      const old = earlier.get(f.key);
      if (!old) continue;
      if (old.type !== f.type)
        return { ok: false, message: `"${f.question}" was a ${old.type} question; add it as a new question to change its type.` };
      if (f.type === "scale" && (old.min !== f.min || old.max !== f.max))
        return { ok: false, message: `"${f.question}" was a ${old.min}-${old.max} scale; add it as a new question to change the scale.` };
    }

    const latest = versions.at(-1);
    const sameFields = latest !== undefined && sameQuestions(asFields(latest.fields), fields);
    const renamed = input.name !== t.name;
    const version = sameFields ? latest.version : (latest?.version ?? 0) + 1;
    if (sameFields && !renamed) return { ok: true, templateId: t.id, version, newVersion: false };

    if (!sameFields) await tx.insert(questionnaireTemplateVersions).values({ templateId: t.id, version, fields });
    await tx
      .update(questionnaireTemplates)
      .set({ name: input.name, updatedAt: new Date() })
      .where(eq(questionnaireTemplates.id, t.id));
    const before = latest ? asFields(latest.fields).map((f) => f.key) : [];
    const after = fields.map((f) => f.key);
    await tx.insert(auditLog).values({
      action: "questionnaire.save",
      entity: "questionnaire_template",
      entityId: t.id,
      meta: {
        version,
        newVersion: !sameFields,
        renamed,
        added: after.filter((k) => !before.includes(k)),
        removed: before.filter((k) => !after.includes(k)),
      },
    });
    return { ok: true, templateId: t.id, version, newVersion: !sameFields };
  });
}

/** Assigns a template to a client (null removes it) and records the change. New check-ins use its latest version. */
export async function assignTemplate(
  db: Db,
  clientId: string,
  templateId: string | null,
): Promise<{ ok: true } | { ok: false; message: string }> {
  if (!UUID.test(clientId)) return { ok: false, message: "That client no longer exists." };
  if (templateId !== null && !UUID.test(templateId)) return { ok: false, message: "That template no longer exists." };
  return db.transaction(async (tx) => {
    const [client] = await tx
      .select({ id: clients.id, templateId: clients.questionnaireTemplateId })
      .from(clients)
      .where(eq(clients.id, clientId))
      .for("update");
    if (!client) return { ok: false, message: "That client no longer exists." } as const;
    if (templateId !== null) {
      const [t] = await tx
        .select({ id: questionnaireTemplates.id })
        .from(questionnaireTemplates)
        .where(eq(questionnaireTemplates.id, templateId))
        .for("share");
      if (!t) return { ok: false, message: "That template no longer exists." } as const;
    }
    if (client.templateId === templateId) return { ok: true } as const;
    await tx
      .update(clients)
      .set({ questionnaireTemplateId: templateId, updatedAt: new Date() })
      .where(eq(clients.id, clientId));
    await tx.insert(auditLog).values({
      action: "questionnaire.assign",
      entity: "client",
      entityId: clientId,
      meta: { before: client.templateId, after: templateId },
    });
    return { ok: true } as const;
  });
}
