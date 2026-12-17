import { randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as schema from "../../db/schema";
import { applyMigrations } from "../../db/migrate-sql";
import { testPg } from "../../db/test-pg";
import type { Db } from "../../db/types";
import { callbackPage, completeGoogleConnect, disconnectGoogle, resultPath } from "./connect";
import { codeChallenge, GOOGLE_SCOPES, newOAuthState, type OAuthState, signOAuthState } from "./oauth-state";
import { bumpSessionEpoch } from "../auth/session-epoch";
import { getGoogleConnection, storedToken } from "./store";
import { openToken, tokenKey } from "./token-crypto";

// Made-up accounts, codes and tokens only; Google is a fake fetch.
const SECRET = "s".repeat(40);
const NOW = new Date("2026-11-23T12:00:00Z");
const ENV = {
  GOOGLE_CLIENT_ID: "fake-client.apps.example",
  GOOGLE_CLIENT_SECRET: "fake-client-secret",
  GOOGLE_TOKEN_KEY: randomBytes(32).toString("base64"),
  COACH_URL: "https://coach.example.test",
};
const ALL_SCOPES = Object.values(GOOGLE_SCOPES).join(" ");

type Grant = { refresh?: string | null; scope?: string; email?: string; permissionId?: string; tokenStatus?: number };

/** A fake Google: one grant per authorization code, plus a log of every call. */
function fakeGoogle(grants: Record<string, Grant>) {
  const calls: { url: string; body?: URLSearchParams; auth?: string | null }[] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body instanceof URLSearchParams ? init.body : undefined;
    const auth = new Headers(init?.headers).get("authorization");
    calls.push({ url, body, auth });
    if (url === "https://oauth2.googleapis.com/token") {
      const g = grants[body!.get("code")!];
      if (!g || g.tokenStatus) return new Response(JSON.stringify({ error: "invalid_grant", error_description: "secret detail" }), { status: g?.tokenStatus ?? 400 });
      const code = body!.get("code")!;
      return Response.json({ access_token: `access-${code}`, ...(g.refresh === null ? {} : { refresh_token: g.refresh ?? `refresh-${code}` }), scope: g.scope ?? ALL_SCOPES, token_type: "Bearer" });
    }
    if (url.startsWith("https://www.googleapis.com/drive/v3/about")) {
      const code = auth?.replace("Bearer access-", "") ?? "";
      const g = grants[code];
      return g ? Response.json({ user: { emailAddress: g.email ?? "coach@example.com", permissionId: g.permissionId ?? "fake-perm-coach" } }) : new Response("{}", { status: 401 });
    }
    if (url === "https://oauth2.googleapis.com/revoke") return new Response("", { status: 200 });
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return { fetch: f, calls };
}

let db: Db;
let logs: { step: string; fields: Record<string, unknown> }[];

beforeAll(async () => {
  const pg = testPg();
  await applyMigrations((s) => pg.exec(s));
  db = drizzle(pg, { schema }) as unknown as Db;
});

beforeEach(async () => {
  await db.delete(schema.coachSettings);
  await db.delete(schema.auditLog);
  logs = [];
});

function callback(f: typeof fetch, params: Record<string, string>, o: { state?: OAuthState; cookie?: string | undefined; now?: Date } = {}) {
  const state = o.state ?? newOAuthState(NOW.getTime());
  const cookie = "cookie" in o ? o.cookie : signOAuthState(state, SECRET);
  return completeGoogleConnect(
    { db: async () => db, secret: SECRET, fetch: f, env: ENV, now: () => o.now ?? NOW, log: (step, fields) => logs.push({ step, fields }) },
    { params: new URLSearchParams({ state: state.state, ...params }), cookie },
  );
}

const audits = async () => (await db.select().from(schema.auditLog)).filter((r) => r.action.startsWith("settings.google"));
const refreshTokenStored = async () => openToken(await storedToken(db), tokenKey(ENV));

describe("completeGoogleConnect", () => {
  it("stores a first connect: lowercased email, scopes, sealed token, and an audit row with no email or token", async () => {
    const g = fakeGoogle({ c1: { email: "Coach@Example.com" } });
    const state = newOAuthState(NOW.getTime());
    expect(await callback(g.fetch, { code: "c1" }, { state })).toEqual({ code: "connected" });
    expect(await getGoogleConnection(db)).toEqual({ email: "coach@example.com", connectedAt: NOW.toISOString(), scopes: Object.values(GOOGLE_SCOPES) });
    expect(await refreshTokenStored()).toBe("refresh-c1");
    const [row] = await db.select().from(schema.coachSettings).where(eq(schema.coachSettings.key, "google_oauth"));
    expect(JSON.stringify(row.value)).not.toContain("refresh-c1");
    const exchange = g.calls[0].body!;
    expect(Object.fromEntries(exchange)).toEqual({
      client_id: ENV.GOOGLE_CLIENT_ID,
      client_secret: ENV.GOOGLE_CLIENT_SECRET,
      code: "c1",
      code_verifier: state.verifier,
      redirect_uri: "https://coach.example.test/app/settings/google/callback",
      grant_type: "authorization_code",
    });
    expect(codeChallenge(state.verifier)).not.toBe(state.verifier);
    expect(g.calls[1].auth).toBe("Bearer access-c1");
    const a = await audits();
    expect(a.map((r) => [r.action, r.meta])).toEqual([["settings.google_connect", { first: true }]]);
    expect(JSON.stringify(a)).not.toMatch(/coach@|refresh-/i);
  });

  it("replaces the token when the same account reconnects", async () => {
    const g = fakeGoogle({ c1: {}, c2: { email: "COACH@example.com" } });
    await callback(g.fetch, { code: "c1" });
    const later = new Date(NOW.getTime() + 86_400_000);
    expect(await callback(g.fetch, { code: "c2" }, { now: later, state: newOAuthState(later.getTime()) })).toEqual({ code: "connected" });
    expect(await refreshTokenStored()).toBe("refresh-c2");
    expect(await getGoogleConnection(db)).toMatchObject({ connectedAt: later.toISOString() });
    expect((await audits()).map((r) => r.meta)).toEqual([{ first: true }, { first: false }]);
    expect(g.calls.some((c) => c.url.includes("revoke"))).toBe(false);
  });

  it("refuses another account (another permissionId, even with the same address), changes nothing and revokes nothing", async () => {
    const g = fakeGoogle({ c1: {}, c2: { email: "someone.else@example.com", permissionId: "fake-perm-other" }, c3: { permissionId: "fake-perm-other" } });
    await callback(g.fetch, { code: "c1" });
    expect(await callback(g.fetch, { code: "c2" })).toEqual({ code: "wrong_account" });
    expect(await callback(g.fetch, { code: "c3" })).toEqual({ code: "wrong_account" });
    expect(await getGoogleConnection(db)).toMatchObject({ email: "coach@example.com" });
    expect(await refreshTokenStored()).toBe("refresh-c1");
    expect(g.calls.some((c) => c.url.includes("revoke"))).toBe(false);
    expect(await audits()).toHaveLength(1);
  });

  it("accepts the same account under a new address and updates the stored one", async () => {
    const g = fakeGoogle({ c1: {}, c2: { email: "renamed.coach@example.com" } });
    await callback(g.fetch, { code: "c1" });
    expect(await callback(g.fetch, { code: "c2" })).toEqual({ code: "connected" });
    expect(await getGoogleConnection(db)).toMatchObject({ email: "renamed.coach@example.com" });
    expect(await refreshTokenStored()).toBe("refresh-c2");
  });

  it("shows a row without an account id as malformed, which Disconnect removes", async () => {
    await db.insert(schema.coachSettings).values({ key: "google_oauth", value: { v: 1, email: "coach@example.com" } });
    expect(await getGoogleConnection(db)).toBe("malformed");
    const g = fakeGoogle({ c1: {} });
    expect(await callback(g.fetch, { code: "c1" })).toEqual({ code: "wrong_account" });
    expect(await disconnectGoogle(db, { fetch: g.fetch, env: ENV, now: NOW })).toBe("disconnected");
    expect(await callback(g.fetch, { code: "c1" })).toEqual({ code: "connected" });
  });

  it("refuses a grant missing a scope, naming it by fixed code, without revoking", async () => {
    const g = fakeGoogle({ c1: {}, c2: { scope: `${GOOGLE_SCOPES.drive} openid` } });
    await callback(g.fetch, { code: "c1" });
    expect(await callback(g.fetch, { code: "c2" })).toEqual({ code: "missing_scope", missing: ["spreadsheets", "gmail_send"] });
    expect(await refreshTokenStored()).toBe("refresh-c1");
    expect(g.calls.some((c) => c.url.includes("revoke"))).toBe(false);
    expect(resultPath({ code: "missing_scope", missing: ["spreadsheets", "gmail_send"] })).toBe("/app/settings?google=missing_scope&missing=spreadsheets.gmail_send#google");
  });

  it("refuses a grant with no refresh token, storing nothing", async () => {
    const g = fakeGoogle({ c1: { refresh: null } });
    expect(await callback(g.fetch, { code: "c1" })).toEqual({ code: "no_refresh_token" });
    expect(await getGoogleConnection(db)).toBeNull();
  });

  it("answers Google's error as denied, after checking state, and never calls Google", async () => {
    const g = fakeGoogle({});
    expect(await callback(g.fetch, { error: "access_denied" })).toEqual({ code: "denied" });
    expect(await callback(g.fetch, { error: "access_denied" }, { cookie: undefined })).toEqual({ code: "expired_state" });
    expect(g.calls).toEqual([]);
  });

  it("needs the signed, unexpired cookie and the same state", async () => {
    const g = fakeGoogle({ c1: {} });
    const state = newOAuthState(NOW.getTime());
    const cookie = signOAuthState(state, SECRET);
    const run = (params: Record<string, string>, o: Parameters<typeof callback>[2]) => callback(g.fetch, params, o);
    expect(await run({ code: "c1" }, { state, cookie: undefined })).toEqual({ code: "expired_state" });
    expect(await run({ code: "c1" }, { state, cookie: signOAuthState(state, "t".repeat(40)) })).toEqual({ code: "expired_state" });
    expect(await run({ code: "c1" }, { state, cookie, now: new Date(NOW.getTime() + 601_000) })).toEqual({ code: "expired_state" });
    // A valid cookie this request did not match is kept for the real callback.
    expect(await run({ code: "c1" }, { state: { ...state, state: "another-state" }, cookie })).toEqual({ code: "expired_state", keepCookie: true });
    expect(g.calls).toEqual([]);
    expect(await getGoogleConnection(db)).toBeNull();
  });

  it("refuses a connect started before a Sign out everywhere, before any Google call", async () => {
    const g = fakeGoogle({ c1: {} });
    const state = newOAuthState(NOW.getTime(), 0);
    await bumpSessionEpoch(db, NOW);
    expect(await callback(g.fetch, { code: "c1" }, { state })).toEqual({ code: "expired_state" });
    expect(g.calls).toEqual([]);
    expect(await getGoogleConnection(db)).toBeNull();
    // One started under the new epoch goes through.
    expect(await callback(g.fetch, { code: "c1" }, { state: newOAuthState(NOW.getTime(), 1) })).toEqual({ code: "connected" });
  });

  it("fails plainly on a refused exchange, logging only a step and a status", async () => {
    const g = fakeGoogle({ c1: { tokenStatus: 400 } });
    expect(await callback(g.fetch, { code: "c1" })).toEqual({ code: "failed" });
    expect(logs).toEqual([{ step: "token", fields: { status: 400 } }]);
    expect(JSON.stringify(logs)).not.toMatch(/secret detail|c1/);
  });

  it("fails without a key, logging no value", async () => {
    const g = fakeGoogle({ c1: {} });
    const r = await completeGoogleConnect(
      { db: async () => db, secret: SECRET, fetch: g.fetch, env: { ...ENV, GOOGLE_TOKEN_KEY: "short" }, now: () => NOW, log: (step, fields) => logs.push({ step, fields }) },
      { params: new URLSearchParams({ state: "x", code: "c1" }), cookie: signOAuthState({ state: "x", verifier: "v", exp: NOW.getTime() / 1000 + 60, ep: 0 }, SECRET) },
    );
    expect(r).toEqual({ code: "failed" });
    expect(JSON.stringify(logs)).not.toContain("short");
    expect(await getGoogleConnection(db)).toBeNull();
  });

  it("lets exactly one of two racing first connects with different accounts win", async () => {
    const g = fakeGoogle({ a: { email: "first@example.com", permissionId: "fake-perm-a" }, b: { email: "second@example.com", permissionId: "fake-perm-b" } });
    const results = await Promise.all([callback(g.fetch, { code: "a" }), callback(g.fetch, { code: "b" })]);
    expect(results.map((r) => r.code).sort()).toEqual(["connected", "wrong_account"]);
    const winner = results[0].code === "connected" ? "a" : "b";
    expect(await refreshTokenStored()).toBe(`refresh-${winner}`);
    expect(await audits()).toHaveLength(1);
  });
});

describe("callbackPage", () => {
  it("is a 200 page that moves on to Settings with no referrer and no caching", async () => {
    const res = callbackPage({ code: "missing_scope", missing: ["drive"] });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const html = await res.text();
    expect(html).toContain('<meta name="referrer" content="no-referrer">');
    expect(html).toContain('<meta http-equiv="refresh" content="0;url=/app/settings?google=missing_scope&amp;missing=drive#google">');
    expect(html).toContain('<a href="/app/settings?google=missing_scope&amp;missing=drive#google">');
  });
});

describe("disconnectGoogle", () => {
  it("revokes the stored token, deletes the row and audits without the email", async () => {
    const g = fakeGoogle({ c1: {} });
    await callback(g.fetch, { code: "c1" });
    expect(await disconnectGoogle(db, { fetch: g.fetch, env: ENV, now: NOW })).toBe("disconnected");
    expect(g.calls.filter((c) => c.url.includes("revoke")).map((c) => c.body!.get("token"))).toEqual(["refresh-c1"]);
    expect(await getGoogleConnection(db)).toBeNull();
    const a = await audits();
    expect(a.map((r) => [r.action, r.meta])).toEqual([["settings.google_connect", { first: true }], ["settings.google_disconnect", {}]]);
    expect(await disconnectGoogle(db, { fetch: g.fetch, env: ENV, now: NOW })).toBe("not_connected");
  });

  it("still deletes when the token cannot be opened or Google cannot be reached", async () => {
    const g = fakeGoogle({ c1: {} });
    await callback(g.fetch, { code: "c1" });
    const down = (async () => {
      throw new Error("offline");
    }) as typeof fetch;
    expect(await disconnectGoogle(db, { fetch: down, env: { ...ENV, GOOGLE_TOKEN_KEY: randomBytes(32).toString("base64") }, now: NOW })).toBe("disconnected");
    expect(await getGoogleConnection(db)).toBeNull();
  });

  it("keeps a row a connect replaced between the read and the delete, and revokes nothing", async () => {
    const g = fakeGoogle({ c1: {}, c2: {} });
    await callback(g.fetch, { code: "c1" });
    // The reconnect lands inside Disconnect's transaction, after its read: the transaction's first delete call runs it.
    const racing = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop !== "transaction") return Reflect.get(target, prop, receiver);
        return (fn: (tx: Db) => Promise<unknown>) =>
          target.transaction((tx) => {
            const wrapped = new Proxy(tx, {
              get(t, p, r) {
                if (p !== "delete") return Reflect.get(t, p, r);
                return (table: typeof schema.coachSettings) => {
                  const del = t.delete(table);
                  return {
                    where: (cond: Parameters<typeof del.where>[0]) => ({
                      returning: async (cols: Parameters<ReturnType<typeof del.where>["returning"]>[0]) => {
                        await t
                          .update(schema.coachSettings)
                          .set({ value: sql`jsonb_set(${schema.coachSettings.value}, '{connectedAt}', '"2026-11-24T00:00:00.000Z"')` })
                          .where(eq(schema.coachSettings.key, "google_oauth"));
                        return del.where(cond).returning(cols);
                      },
                    }),
                  };
                };
              },
            });
            return fn(wrapped as unknown as Db);
          });
      },
    });
    expect(await disconnectGoogle(racing as Db, { fetch: g.fetch, env: ENV, now: NOW })).toBe("changed");
    expect(g.calls.filter((c) => c.url.includes("revoke"))).toEqual([]);
    expect(await getGoogleConnection(db)).not.toBeNull();
    expect((await audits()).map((r) => r.action)).toEqual(["settings.google_connect"]);
  });
});
