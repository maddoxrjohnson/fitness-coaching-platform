import { randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/pglite";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as schema from "../../db/schema";
import { applyMigrations } from "../../db/migrate-sql";
import { testPg } from "../../db/test-pg";
import type { Db } from "../../db/types";
import { loadInboxFolders } from "../checkins/drive-inbox";
import { saveGoogleConnection } from "../google/store";
import { sealToken, tokenKey } from "../google/token-crypto";
import {
  GoogleNotConnected,
  GoogleTokenExpired,
  accessToken,
  diskGoogleFiles,
  loadGoogleSettings,
  reservedSheetIds,
  serviceAccountEmails,
} from "./google-api";

// Made-up ids, accounts and tokens only; Google is a fake fetch.
const NOW = new Date("2026-11-23T12:00:00Z");
const ENV = {
  GOOGLE_STORE: "db",
  GOOGLE_CLIENT_ID: "fake-client.apps.example",
  GOOGLE_CLIENT_SECRET: "fake-client-secret",
  GOOGLE_TOKEN_KEY: randomBytes(32).toString("base64"),
};

let db: Db;

beforeAll(async () => {
  const pg = testPg();
  await applyMigrations((s) => pg.exec(s));
  db = drizzle(pg, { schema }) as unknown as Db;
});

beforeEach(async () => {
  await db.delete(schema.coachSettings);
});

const connect = (token = "fake-refresh-0001") =>
  saveGoogleConnection(db, { v: 1, email: "coach@example.com", permissionId: "fake-perm-0001", scopes: [], connectedAt: NOW.toISOString(), token: sealToken(token, tokenKey(ENV)) }, NOW);

const setFiles = (value: Record<string, unknown>) => db.insert(schema.coachSettings).values({ key: "google_files", value });

function tokenEndpoint(answer: Response) {
  const bodies: URLSearchParams[] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    expect(String(input)).toBe("https://oauth2.googleapis.com/token");
    bodies.push(init!.body as URLSearchParams);
    return answer.clone();
  }) as typeof fetch;
  return { fetch: f, bodies };
}

describe("accessToken in db mode", () => {
  it("refreshes with the decrypted token and the Web client from the environment", async () => {
    await connect();
    const t = tokenEndpoint(Response.json({ access_token: "fake-access" }));
    expect(await accessToken({ db, env: ENV, fetch: t.fetch })).toBe("fake-access");
    expect(Object.fromEntries(t.bodies[0])).toEqual({
      client_id: ENV.GOOGLE_CLIENT_ID,
      client_secret: ENV.GOOGLE_CLIENT_SECRET,
      refresh_token: "fake-refresh-0001",
      grant_type: "refresh_token",
    });
  });

  it("says to reconnect on Settings when Google refuses the token", async () => {
    await connect();
    const t = tokenEndpoint(Response.json({ error: "invalid_grant" }, { status: 400 }));
    const err = await accessToken({ db, env: ENV, fetch: t.fetch }).catch((e) => e);
    expect(err).toBeInstanceOf(GoogleTokenExpired);
    expect(err).not.toBeInstanceOf(GoogleNotConnected);
    expect(err.message).toBe("The Google connection has expired or was removed. Reconnect Google on Settings.");
  });

  it("says Google is not connected when there is no row, without calling Google", async () => {
    const t = tokenEndpoint(Response.json({}));
    const err = await accessToken({ db, env: ENV, fetch: t.fetch }).catch((e) => e);
    expect(err).toBeInstanceOf(GoogleNotConnected);
    expect(err).toBeInstanceOf(GoogleTokenExpired);
    expect(err.message).toBe("Google is not connected yet. Connect Google on Settings.");
    expect(t.bodies).toEqual([]);
  });

  it("names a missing variable, never a value, and needs a database", async () => {
    await connect();
    const t = tokenEndpoint(Response.json({}));
    await expect(accessToken({ db, env: { ...ENV, GOOGLE_CLIENT_SECRET: "" }, fetch: t.fetch })).rejects.toThrow(/^GOOGLE_CLIENT_SECRET is not set/);
    await expect(accessToken({ db, env: { ...ENV, GOOGLE_TOKEN_KEY: undefined }, fetch: t.fetch })).rejects.toThrow(/^GOOGLE_TOKEN_KEY is not set/);
    await expect(accessToken({ env: ENV, fetch: t.fetch })).rejects.toThrow(/no database was passed/);
    // The coach copy is db mode whatever GOOGLE_STORE says, and never reads the disk.
    await expect(accessToken({ dir: "/nonexistent", env: { ...ENV, GOOGLE_STORE: "disk", COACH_ONLY: "1" }, fetch: t.fetch })).rejects.toThrow(/no database was passed/);
    expect(t.bodies).toEqual([]);
  });

  it("keeps the consent.py wording in disk mode", () => {
    expect(new GoogleTokenExpired().message).toMatch(/consent\.py/);
  });
});

describe("ids in db mode", () => {
  it("reads google_files with the disk files' rules", async () => {
    const src = { db, env: ENV };
    expect(await reservedSheetIds(src)).toEqual([]);
    expect(await serviceAccountEmails(src)).toEqual([]);
    expect(await loadInboxFolders(src)).toBeNull();
    await expect(loadGoogleSettings(src)).rejects.toThrow(/No prepared template is set up yet/);

    await setFiles({ templateId: "fakeTemplate0001", preparedTemplateId: "  ", testSheetId: "fakeTest0001", inboxFolderId: "fakeInbox", doneFolderId: "fakeInbox", serviceAccountEmail: "bot@example.com", other: "x" });
    expect(await reservedSheetIds(src)).toEqual(["fakeTemplate0001", "fakeTest0001"]);
    expect(await serviceAccountEmails(src)).toEqual(["bot@example.com"]);
    // The same folder twice is no folders.
    expect(await loadInboxFolders(src)).toBeNull();

    await db.delete(schema.coachSettings);
    await setFiles({ preparedTemplateId: "fakePrepared0001", inboxFolderId: "fakeInbox", doneFolderId: "fakeDone" });
    expect(await loadInboxFolders(src)).toEqual({ inbox: "fakeInbox", done: "fakeDone" });
    await connect();
    const t = tokenEndpoint(Response.json({ access_token: "fake-access" }));
    const settings = await loadGoogleSettings({ ...src, fetch: t.fetch });
    expect(settings.preparedId).toBe("fakePrepared0001");
    expect(settings.allowedEmails).toEqual([]);
  });

  it("reads the same ids from disk files in disk mode", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gcfg-"));
    writeFileSync(join(dir, "template-id"), "fakeTemplate0001\n");
    writeFileSync(join(dir, "checkin-inbox-folder-id"), "fakeInbox\n");
    writeFileSync(join(dir, "checkin-done-folder-id"), "fakeDone\n");
    writeFileSync(join(dir, "sa.json"), JSON.stringify({ client_email: "bot@example.com" }));
    expect(diskGoogleFiles(dir)).toEqual({ templateId: "fakeTemplate0001", inboxFolderId: "fakeInbox", doneFolderId: "fakeDone", serviceAccountEmail: "bot@example.com" });
    expect(await loadInboxFolders({ dir, env: {} })).toEqual({ inbox: "fakeInbox", done: "fakeDone" });
    expect(await serviceAccountEmails({ dir, env: {} })).toEqual(["bot@example.com"]);
  });
});
