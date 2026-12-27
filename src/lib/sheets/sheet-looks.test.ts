import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applyMigrations } from "../../db/migrate-sql";
import * as schema from "../../db/schema";
import { testPg } from "../../db/test-pg";
import type { Db } from "../../db/types";
import type { GoogleApi } from "./google-api-type";
import { GoogleTokenExpired } from "./google-api";
import { lookAtSheets, sheetFindings } from "./sheet-looks";

// Fake Drive only: fictional clients, made-up file ids and example.com accounts.
const T0 = new Date("2026-11-23T15:00:00Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const SERVICE = "Robot@example.com";
const owner = { type: "user", role: "owner", emailAddress: "coach@example.com" };
const person = (emailAddress: string, over = {}) => ({ type: "user", role: "writer", emailAddress, ...over });
const PRIVATE = { trashed: false, permissions: [owner, person("client@example.com")] };

describe("the daily look at the clients' sheets", () => {
  const pg = testPg();
  const db = drizzle(pg, { schema }) as unknown as Db;
  /** What Drive answers for each file id: a body, or an error to throw. */
  let drive: Record<string, unknown>;
  let calls: { method: string; url: string }[];
  let signIns: number;

  const api: GoogleApi = async (method, url) => {
    calls.push({ method, url });
    const answer = drive[/files\/([^?]+)/.exec(url)![1]];
    if (answer instanceof Error) throw answer;
    return answer;
  };
  const refusal = (status: number) => new Error(`GET https://www.googleapis.com/drive/v3/files/<id> -> ${status} {"error":"made up"}`);
  const look = (at: Date, over: { connect?: () => Promise<GoogleApi>; shouldStop?: () => boolean } = {}) =>
    lookAtSheets(db, over.connect ?? (async () => (signIns++, api)), { allowedEmails: [SERVICE], clock: () => at, shouldStop: over.shouldStop });
  async function client(name: string, fileId: string | null, status: "active" | "lapsed" | "archived" = "active"): Promise<string> {
    const [c] = await db.insert(schema.clients).values({ displayName: name, timezone: "UTC", status, sheetFileId: fileId }).returning();
    return c.id;
  }
  const saved = async () => (await db.select().from(schema.coachSettings).where(eq(schema.coachSettings.key, "sheet_looks")))[0]?.value as Record<string, unknown> | undefined;
  const findings = (now = T0) => sheetFindings(db, now);
  /** The findings as "kind" or "kind before <day>", in the order told. */
  const told = async () => (await findings()).findings.map((f) => (f.restoreBefore ? `${f.problem} before ${f.restoreBefore}` : f.problem));
  const after = (ms: number) => new Date(T0.getTime() + ms);

  beforeAll(async () => {
    await applyMigrations((s) => pg.exec(s));
  });
  beforeEach(async () => {
    drive = {};
    calls = [];
    signIns = 0;
    await db.delete(schema.coachSettings);
    await db.delete(schema.clients);
  });
  afterAll(async () => {
    await pg.close();
  });

  it("asks Drive once a day about each sheet, with one GET and one sign-in, and leaves archived clients and those with no sheet out", async () => {
    const jordan = await client("Jordan Fictional", "file-jordan");
    const riley = await client("Riley Example", "file-riley", "lapsed");
    await client("Sam Archived", "file-sam", "archived");
    await client("Casey Nosheet", null);
    drive = { "file-jordan": PRIVATE, "file-riley": PRIVATE };

    expect(await look(T0)).toEqual({ looked: 2, refused: 0, failed: 0, notTried: 0, signInExpired: false });
    const fields = "trashed%2Cpermissions(type%2Crole%2CemailAddress%2Cdeleted)";
    expect(calls.map((c) => `${c.method} ${c.url}`).sort()).toEqual(["file-jordan", "file-riley"].map((id) => `GET https://www.googleapis.com/drive/v3/files/${id}?supportsAllDrives=true&fields=${fields}`));
    expect(signIns).toBe(1);
    // Ids, kinds and times only.
    const at = T0.toISOString();
    expect(await saved()).toEqual({ [jordan]: { lookedAt: at, keptAt: at, problems: {} }, [riley]: { lookedAt: at, keptAt: at, problems: {} } });
    expect(await findings()).toEqual({ findings: [], lasting: [] });

    // Not again within the day, not even a sign-in; then again.
    expect(await look(after(DAY - 1))).toEqual({ looked: 0, refused: 0, failed: 0, notTried: 0, signInExpired: false });
    expect([calls.length, signIns]).toEqual([2, 1]);
    expect(await look(after(DAY))).toMatchObject({ looked: 2 });
    // A sheet linked since is looked at by the next pass, by itself.
    await client("Alex Example", "file-alex");
    drive["file-alex"] = PRIVATE;
    expect(await look(after(DAY + HOUR))).toMatchObject({ looked: 1 });
  });

  it("says a sheet is in the trash, to be restored before 30 days from the last look that found it outside", async () => {
    const id = await client("Jordan Fictional", "file-jordan");
    drive["file-jordan"] = PRIVATE;
    await look(T0); // 23 Nov
    drive["file-jordan"] = { ...PRIVATE, trashed: true };
    await look(after(DAY));
    // 29 days on, so the date holds in every time zone.
    const first = { clientId: id, name: "Jordan Fictional", problem: "trashed", since: after(DAY).toISOString(), restoreBefore: "2026-12-22" };
    expect((await findings()).findings).toEqual([first]);
    // The same problem and the same date while it lasts.
    await look(after(3 * DAY));
    expect((await findings()).findings).toEqual([first]);
    // Restored, then in the trash again: a new problem with its own date.
    drive["file-jordan"] = PRIVATE;
    await look(after(5 * DAY));
    expect(await findings()).toEqual({ findings: [], lasting: [] });
    drive["file-jordan"] = { ...PRIVATE, trashed: true };
    await look(after(6 * DAY));
    expect((await findings()).findings).toEqual([{ ...first, since: after(6 * DAY).toISOString(), restoreBefore: "2026-12-27" }]);
  });

  it("gives no date for a sheet already in the trash at the first look, or once the day has come", async () => {
    await client("Jordan Fictional", "file-jordan");
    drive["file-jordan"] = { ...PRIVATE, trashed: true };
    await look(T0);
    expect(await told()).toEqual(["trashed"]);
    // Found in the trash only after a long time without an answer, so the date it counts to has passed.
    drive["file-jordan"] = PRIVATE;
    await look(after(DAY)); // 24 Nov, so the day is 23 Dec
    drive["file-jordan"] = { ...PRIVATE, trashed: true };
    await look(after(29 * DAY));
    expect((await findings(after(29 * DAY))).findings).toMatchObject([{ problem: "trashed", restoreBefore: "2026-12-23" }]);
    expect((await findings(after(30 * DAY))).findings).toMatchObject([{ problem: "trashed", restoreBefore: null }]);
  });

  it.each([
    ["the owner alone", [owner], []],
    ["its client and the app's service account, whatever the case", [owner, person("client@example.com"), person("rObOt@example.com", { role: "reader" })], []],
    ["its client and an account since deleted", [owner, person("client@example.com"), { type: "user", role: "reader", deleted: true }], []],
    ["two people", [owner, person("client@example.com"), person("friend@example.com", { role: "reader" })], ["people"]],
    ["two people, one with no address given", [owner, person("client@example.com"), { type: "user", role: "reader" }], ["people"]],
    ["anyone with the link", [owner, { type: "anyone", role: "reader" }], ["anyone"]],
    ["a whole domain", [owner, { type: "domain", role: "reader" }], ["domain"]],
    ["a group", [owner, person("client@example.com"), { type: "group", role: "reader", emailAddress: "club@example.com" }], ["group"]],
    ["a group using the service account's address", [owner, { type: "group", role: "reader", emailAddress: SERVICE }], ["group"]],
    ["everything at once", [owner, { type: "anyone", role: "reader" }, person("a@example.com"), person("b@example.com")], ["anyone", "people"]],
  ])("sharing with %s", async (_, permissions, expected) => {
    await client("Jordan Fictional", "file-jordan");
    drive["file-jordan"] = { trashed: false, permissions };
    await look(T0);
    expect(await told()).toEqual(expected);
    expect(JSON.stringify(await saved())).not.toMatch(/example\.com|Jordan|file-jordan/);
  });

  it("keeps the sharing found before when Drive leaves the permissions out", async () => {
    await client("Jordan Fictional", "file-jordan");
    drive["file-jordan"] = { trashed: false, permissions: [owner, { type: "anyone", role: "reader" }] };
    await look(T0);
    const before = await findings();
    drive["file-jordan"] = { trashed: false };
    await look(after(DAY));
    expect(await findings()).toEqual(before);
  });

  it.each([403, 404])("tells of a sheet Drive refuses (%i) only after a day of it, asking at every pass, and keeps what was known", async (status) => {
    await client("Jordan Fictional", "file-jordan");
    drive["file-jordan"] = { ...PRIVATE, trashed: true };
    await look(T0);
    drive["file-jordan"] = refusal(status);
    expect(await look(after(DAY))).toEqual({ looked: 0, refused: 1, failed: 0, notTried: 0, signInExpired: false });
    expect(await told()).toEqual(["trashed"]);
    // Going on, though not told yet.
    expect((await findings()).lasting.map((l) => l.problem)).toEqual(["trashed", "refused"]);
    // Asked again by the next pass, not a day later.
    expect(await look(after(DAY + 15 * 60_000))).toMatchObject({ refused: 1 });
    await look(after(2 * DAY - 1));
    expect(await told()).toEqual(["trashed"]);
    await look(after(2 * DAY));
    expect(await told()).toEqual(["trashed", "refused"]);
    // Opened again: over, and a later refusal starts its own day.
    drive["file-jordan"] = PRIVATE;
    await look(after(3 * DAY));
    expect(await told()).toEqual([]);
    drive["file-jordan"] = refusal(status);
    await look(after(4 * DAY));
    expect(await told()).toEqual([]);
  });

  it("forgets a rate limit (a 403 too) at the next pass, which sees what the sheet is like now", async () => {
    await client("Jordan Fictional", "file-jordan");
    drive["file-jordan"] = new Error('GET https://www.googleapis.com/drive/v3/files/<id> -> 403 {"error":{"errors":[{"reason":"userRateLimitExceeded"}]}}');
    expect(await look(T0)).toMatchObject({ refused: 1 });
    drive["file-jordan"] = { ...PRIVATE, trashed: true };
    expect(await look(after(15 * 60_000))).toMatchObject({ looked: 1 });
    expect((await findings()).lasting.map((l) => l.problem)).toEqual(["trashed"]);
    // Another a day later is a new one, not two days of refusals.
    drive["file-jordan"] = refusal(403);
    await look(after(DAY + 15 * 60_000));
    expect(await told()).toEqual(["trashed"]);
  });

  it("keeps a known problem, with the time it was first seen, through failures that give no answer", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await client("Jordan Fictional", "file-jordan");
      drive["file-jordan"] = { ...PRIVATE, trashed: true };
      await look(T0);
      const before = await findings();
      expect(before.findings).toMatchObject([{ problem: "trashed", since: T0.toISOString() }]);
      for (const answer of [refusal(503), new DOMException("timed out", "TimeoutError"), {}]) {
        drive["file-jordan"] = answer;
        expect(await look(after(DAY))).toMatchObject({ looked: 0, failed: 1 });
        expect(await findings()).toEqual(before);
      }
      const connect = async () => {
        throw new GoogleTokenExpired("db");
      };
      expect(await look(after(DAY), { connect })).toMatchObject({ signInExpired: true });
      expect(await findings()).toEqual(before);
      drive["file-jordan"] = { ...PRIVATE, trashed: true };
      expect(await look(after(DAY + HOUR))).toMatchObject({ looked: 1 });
      expect(await findings()).toEqual(before);
    } finally {
      logged.mockRestore();
    }
  });

  it("stops at the first call that times out, so a hanging Drive leaves time for the alerts", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      for (const name of ["one", "two", "three"]) {
        await client(`Client ${name}`, `file-${name}`);
        drive[`file-${name}`] = new DOMException("The operation was aborted due to timeout", "TimeoutError");
      }
      expect(await look(T0)).toEqual({ looked: 0, refused: 0, failed: 1, notTried: 2, signInExpired: false });
      expect(calls).toHaveLength(1);
      expect(logged.mock.calls).toEqual([["sheet not looked at in Google", { error: "TimeoutError" }]]);
    } finally {
      logged.mockRestore();
    }
  });

  it("takes any other failure as no answer: nothing changes, it is logged without the client, and the next pass asks again", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await client("Jordan Fictional", "file-jordan");
      await client("Riley Example", "file-riley");
      drive = { "file-jordan": refusal(503), "file-riley": PRIVATE };
      expect(await look(T0)).toEqual({ looked: 1, refused: 0, failed: 1, notTried: 0, signInExpired: false });
      expect(logged.mock.calls).toEqual([["sheet not looked at in Google", { error: "Error", status: "503" }]]);
      // A body that does not say, too.
      drive["file-jordan"] = {};
      expect(await look(after(15 * 60_000))).toMatchObject({ looked: 0, failed: 1 });
      expect(await findings()).toEqual({ findings: [], lasting: [] });
      drive["file-jordan"] = PRIVATE;
      expect(await look(after(30 * 60_000))).toMatchObject({ looked: 1, failed: 0 });
    } finally {
      logged.mockRestore();
    }
  });

  it("stops at an expired sign-in or when told to, keeping what it had found", async () => {
    await client("Jordan Fictional", "file-jordan");
    await client("Riley Example", "file-riley");
    drive = { "file-jordan": PRIVATE, "file-riley": PRIVATE };
    const expired = async () => {
      throw new GoogleTokenExpired("db");
    };
    expect(await look(T0, { connect: expired })).toEqual({ looked: 0, refused: 0, failed: 1, notTried: 1, signInExpired: true });
    expect(await saved()).toBeUndefined();
    let asked = 0;
    expect(await look(T0, { shouldStop: () => asked++ > 0 })).toMatchObject({ looked: 1, notTried: 1 });
    // The next pass looks at the one left.
    expect(await look(after(15 * 60_000))).toMatchObject({ looked: 1, notTried: 0 });
    expect(Object.keys((await saved())!)).toHaveLength(2);
  });

  it("drops what it kept about a client archived or deleted since, and tells nothing about them meanwhile", async () => {
    const jordan = await client("Jordan Fictional", "file-jordan");
    const riley = await client("Riley Example", "file-riley");
    drive = { "file-jordan": { ...PRIVATE, trashed: true }, "file-riley": { ...PRIVATE, trashed: true } };
    await look(T0);
    expect(await told()).toEqual(["trashed", "trashed"]);
    await db.update(schema.clients).set({ status: "archived" }).where(eq(schema.clients.id, jordan));
    await db.delete(schema.clients).where(eq(schema.clients.id, riley));
    expect((await findings()).findings).toEqual([]);
    expect(await look(after(15 * 60_000))).toMatchObject({ looked: 0 });
    expect(await saved()).toEqual({});
  });

  it("reads a damaged saved value as no look, so the sheet is looked at again", async () => {
    const id = await client("Jordan Fictional", "file-jordan");
    drive["file-jordan"] = PRIVATE;
    for (const value of ["text", [1], { [id]: { lookedAt: "never", problems: { trashed: T0.toISOString() } } }, { [id]: null, "not-an-id": { lookedAt: T0.toISOString() } }, { [id]: { lookedAt: after(40 * DAY).toISOString() } }]) {
      await db.delete(schema.coachSettings);
      await db.insert(schema.coachSettings).values({ key: "sheet_looks", value });
      expect((await findings()).findings).toEqual([]);
      expect(await look(T0)).toMatchObject({ looked: 1 });
      expect(Object.keys((await saved())!)).toEqual([id]);
    }
  });
});
