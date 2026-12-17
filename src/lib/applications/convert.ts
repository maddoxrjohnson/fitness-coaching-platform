import { and, asc, eq, ne, sql } from "drizzle-orm";
import { applications, auditLog, clients } from "../../db/schema";
import { type Db, rowsOf } from "../../db/types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ConvertResult =
  /** `made` is false when the application was already converted (a double click) and this is its client. */
  | { ok: true; clientId: string; made: boolean }
  /** A client that is not archived already has this email; nothing was made. Link to it instead. */
  | { ok: false; reason: "duplicate"; clientId: string }
  | { ok: false; reason: "missing" | "closed" };

const sameEmail = (email: string) => sql`lower(${clients.email}) = lower(${email})`;

/**
 * Turns a new or reviewed application into a client at the "approved" stage, in one transaction. The application row
 * is locked first, so two calls at once make one client: the second waits, then sees it converted. Audit rows hold ids
 * only, never the name or email.
 */
export async function convertApplication(db: Db, id: string): Promise<ConvertResult> {
  if (!UUID.test(id)) return { ok: false, reason: "missing" };
  return db.transaction(async (tx): Promise<ConvertResult> => {
    const [app] = await tx.select().from(applications).where(eq(applications.id, id)).for("update");
    if (!app) return { ok: false, reason: "missing" };
    if (app.status === "converted") return app.clientId ? { ok: true, clientId: app.clientId, made: false } : { ok: false, reason: "closed" };
    if (app.status !== "new" && app.status !== "reviewed") return { ok: false, reason: "closed" };

    // Two different applications with one email, converted at once, would each find no client; this lock (per email,
    // released at commit) makes the second wait and then find the first one's client.
    await lockEmail(tx, app.email);
    const [existing] = await tx
      .select({ id: clients.id })
      .from(clients)
      .where(and(sameEmail(app.email), ne(clients.status, "archived")))
      .orderBy(asc(clients.createdAt))
      .limit(1);
    if (existing) return { ok: false, reason: "duplicate", clientId: existing.id };

    return { ok: true, clientId: await makeClientFromApplication(tx, app, "approved"), made: true };
  });
}

/**
 * Takes the per-email lock (released at commit) that every path making a client from an email holds while it looks
 * for a client with that email, so two of them at once make one client.
 */
export async function lockEmail(tx: Db, email: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(lower(${email})))`);
}

/**
 * Makes the client for an open application at `stage`, marks the application converted and audits ids only. The
 * caller holds the application's row lock and its email lock, inside its transaction, and has checked that no client
 * that is not archived has this email.
 */
export async function makeClientFromApplication(
  tx: Db,
  app: Pick<typeof applications.$inferSelect, "id" | "name" | "email" | "phone" | "timezone">,
  stage: "approved" | "paid",
): Promise<string> {
  // Plain SQL naming only these columns: the hosted site's role may insert no others (scripts/site-role.sql), and
  // drizzle's insert names every column.
  const res = await tx.execute(sql`
    insert into clients (display_name, email, phone, timezone, status)
    values (${app.name}, ${app.email}, ${app.phone}, ${app.timezone}, ${stage})
    returning id`);
  const [c] = rowsOf<{ id: string }>(res);
  await tx.update(applications).set({ status: "converted", clientId: c.id }).where(eq(applications.id, app.id));
  const meta = stage === "approved" ? { clientId: c.id } : { clientId: c.id, stage };
  await tx.insert(auditLog).values({ action: "application.convert", entity: "application", entityId: app.id, meta });
  return c.id;
}

export type LinkResult = { ok: true; clientId: string } | { ok: false; reason: "missing" | "closed" };

/**
 * Links a new or reviewed application to the existing client with the same email (not archived), and marks it
 * converted. The client is left as it is.
 */
export async function linkApplication(db: Db, id: string, clientId: string): Promise<LinkResult> {
  if (!UUID.test(id) || !UUID.test(clientId)) return { ok: false, reason: "missing" };
  return db.transaction(async (tx): Promise<LinkResult> => {
    const [app] = await tx.select().from(applications).where(eq(applications.id, id)).for("update");
    if (!app) return { ok: false, reason: "missing" };
    if (app.status === "converted" && app.clientId === clientId) return { ok: true, clientId };
    if (app.status !== "new" && app.status !== "reviewed") return { ok: false, reason: "closed" };
    const [client] = await tx
      .select({ id: clients.id })
      .from(clients)
      .where(and(eq(clients.id, clientId), sameEmail(app.email), ne(clients.status, "archived")));
    if (!client) return { ok: false, reason: "missing" };
    await tx.update(applications).set({ status: "converted", clientId }).where(eq(applications.id, id));
    await tx.insert(auditLog).values({ action: "application.link", entity: "application", entityId: id, meta: { clientId } });
    return { ok: true, clientId };
  });
}
