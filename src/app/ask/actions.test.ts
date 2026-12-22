import { DrizzleQueryError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../db/schema";
import { applyMigrations } from "../../db/migrate-sql";
import { testPg } from "../../db/test-pg";

let db: ReturnType<typeof drizzle<typeof schema>>;
const getDb = vi.fn(async () => db);
vi.mock("@/db/client", () => ({ getDb: () => getDb() }));
// The client address is a test-net one, fresh for each test so the per-address limits never carry over.
let ip = "192.0.2.1";
let ipCount = 0;
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "localhost:3000", "x-real-ip": ip }) }));

const HUMAN = { isHuman: true, isBot: false, isVerifiedBot: false, bypassed: false };
const BOT = { isHuman: false, isBot: true, isVerifiedBot: false, bypassed: false };
const checkBotId = vi.fn(async () => HUMAN);
vi.mock("botid/server", () => ({ checkBotId: () => checkBotId() }));

// Work left for after the response (reportSiteFailure), run by `reported`.
const afterQueue: (() => unknown)[] = [];
vi.mock("next/server", () => ({ after: (fn: () => unknown) => void afterQueue.push(fn) }));
/** Runs what was left for after the response, then the site failures on record. */
async function reported() {
  for (const fn of afterQueue.splice(0)) await fn();
  return (await db.select().from(schema.auditLog)).filter((a) => a.action === "site.failed").map((a) => a.meta);
}

const { askQuestionAction } = await import("./actions");

// Fictional asker only.
function form(over: Record<string, string> = {}): FormData {
  const f = new FormData();
  const fields = { name: "Riley Test", email: "riley@example.com", body: "Do you coach people who train at home?", ...over };
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

const saved = () => db.select({ name: schema.questions.name, email: schema.questions.email, body: schema.questions.body, answeredAt: schema.questions.answeredAt }).from(schema.questions);
const UNAVAILABLE = { status: "error", message: expect.stringMatching(/^Questions cannot be sent/), errors: {} };
const TOO_MANY = { status: "error", message: expect.stringMatching(/^Too many/), errors: {} };

beforeAll(async () => {
  const pg = testPg();
  await applyMigrations((s) => pg.exec(s));
  db = drizzle(pg, { schema });
});

beforeEach(async () => {
  afterQueue.length = 0;
  await db.delete(schema.stripeEvents);
  await db.delete(schema.auditLog);
  vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db"); // not the demo
  getDb.mockClear();
  checkBotId.mockReset();
  checkBotId.mockResolvedValue(HUMAN);
  ip = `192.0.2.${++ipCount}`;
  await db.delete(schema.questions);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("askQuestionAction", () => {
  it("saves the question as new and thanks the asker, after one bot check", async () => {
    expect(await askQuestionAction({ status: "idle" }, form({ name: " Riley  Test ", email: "Riley@Example.com" }))).toEqual({ status: "sent" });
    expect(checkBotId).toHaveBeenCalledTimes(1);
    expect(await saved()).toEqual([{ name: "Riley Test", email: "riley@example.com", body: "Do you coach people who train at home?", answeredAt: null }]);
  });

  it("saves when the asker is free with a call asked for, requires the times then, and drops them when the box is unticked", async () => {
    expect(await askQuestionAction({ status: "idle" }, form({ call: "1" }))).toEqual({ status: "error", message: "Fix the highlighted fields.", errors: { callTimes: "Say when you are free." } });
    expect(await askQuestionAction({ status: "idle" }, form({ call: "1", callTimes: "a".repeat(2001) }))).toMatchObject({ status: "error", errors: { callTimes: expect.stringMatching(/2000/) } });
    expect(checkBotId).not.toHaveBeenCalled();
    expect(await askQuestionAction({ status: "idle" }, form({ name: "Sam Test", call: "1", callTimes: " Weekday evenings, EST " }))).toEqual({ status: "sent" });
    expect(await askQuestionAction({ status: "idle" }, form({ callTimes: "Mornings" }))).toEqual({ status: "sent" });
    // A refused request is named as one.
    expect(await askQuestionAction({ status: "idle" }, form({ call: "1", callTimes: "Mornings", company_url_2: "x" }))).toEqual({
      status: "error",
      message: "Requests cannot be sent right now. Try again later.",
      errors: {},
    });
    const rows = await db.select({ name: schema.questions.name, callTimes: schema.questions.callTimes }).from(schema.questions).orderBy(schema.questions.name);
    expect(rows).toEqual([
      { name: "Riley Test", callTimes: null },
      { name: "Sam Test", callTimes: "Weekday evenings, EST" },
    ]);
  });

  it("in the demo, keeps nothing and makes no bot check", async () => {
    vi.stubEnv("DATABASE_URL", "");
    expect(await askQuestionAction({ status: "idle" }, form())).toEqual({ status: "demo" });
    expect(checkBotId).not.toHaveBeenCalled();
    expect(getDb).not.toHaveBeenCalled();
    expect(await saved()).toHaveLength(0);
  });

  it("refuses the honeypot quietly and invalid fields with their messages, before the bot check or the database", async () => {
    expect(await askQuestionAction({ status: "idle" }, form({ company_url_2: "x" }))).toEqual(UNAVAILABLE);
    expect(await askQuestionAction({ status: "idle" }, form({ email: "nope", body: "" }))).toEqual({
      status: "error",
      message: "Fix the highlighted fields.",
      errors: { email: "Enter a valid email address.", body: "Write your question." },
    });
    expect(await askQuestionAction({ status: "idle" }, form({ body: "a".repeat(2001) }))).toMatchObject({ errors: { body: expect.stringMatching(/2000/) } });
    expect(checkBotId).not.toHaveBeenCalled();
    expect(getDb).not.toHaveBeenCalled();
  });

  it("refuses a bot with the usual message and saves nothing, logging a fixed line only", async () => {
    checkBotId.mockResolvedValueOnce(BOT);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await askQuestionAction({ status: "idle" }, form())).toEqual(UNAVAILABLE);
    expect(warn.mock.calls).toEqual([["question refused: bot"]]);
    expect(await saved()).toHaveLength(0);
  });

  it("fails closed when the bot check throws, logging only the error's name", async () => {
    checkBotId.mockRejectedValueOnce(new Error("VERCEL_OIDC_TOKEN is not set"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await askQuestionAction({ status: "idle" }, form())).toEqual(UNAVAILABLE);
    expect(log.mock.calls).toEqual([["question bot check failed", { error: "Error" }]]);
    expect(await reported()).toEqual([{ what: "question", error: "Error" }]);
    expect(await saved()).toHaveLength(0);
  });

  it("shows the unavailable message when the save fails, logging the error's name and code only", async () => {
    getDb.mockRejectedValueOnce(Object.assign(new Error("insert failed for riley@example.com"), { name: "PostgresError", code: "42501" }));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await askQuestionAction({ status: "idle" }, form())).toEqual(UNAVAILABLE);
    expect(log.mock.calls).toEqual([["question failed", { error: "PostgresError", code: "42501" }]]);
    expect(await reported()).toEqual([{ what: "question", error: "PostgresError", code: "42501" }]);
  });

  it("logs the database's own error for a failed query, which drizzle wraps", async () => {
    const refused = Object.assign(new Error("permission denied for table questions"), { name: "PostgresError", code: "42501" });
    getDb.mockRejectedValueOnce(new DrizzleQueryError("insert into questions", ["riley@example.com"], refused));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await askQuestionAction({ status: "idle" }, form())).toEqual(UNAVAILABLE);
    expect(log.mock.calls).toEqual([["question failed", { error: "PostgresError", code: "42501" }]]);
  });

  it("refuses on the coach-only copy before anything else", async () => {
    vi.stubEnv("COACH_ONLY", "1");
    expect(await askQuestionAction({ status: "idle" }, form())).toEqual(UNAVAILABLE);
    expect(checkBotId).not.toHaveBeenCalled();
    expect(getDb).not.toHaveBeenCalled();
  });

  describe("per-address limits", () => {
    it("lets 20 valid posts an hour from one address through, counting those the bot check refuses", async () => {
      checkBotId.mockResolvedValue(BOT);
      vi.spyOn(console, "warn").mockImplementation(() => {});
      for (let i = 0; i < 20; i++) expect(await askQuestionAction({ status: "idle" }, form())).toEqual(UNAVAILABLE);
      expect(await askQuestionAction({ status: "idle" }, form())).toEqual(TOO_MANY);
      expect(checkBotId).toHaveBeenCalledTimes(20);
    });

    it("lets no more than 20 of a burst of concurrent posts through", async () => {
      const results = await Promise.all(Array.from({ length: 23 }, () => askQuestionAction({ status: "idle" }, form())));
      expect(results.filter((r) => r.status === "sent")).toHaveLength(20);
      expect(results.filter((r) => r.status !== "sent")).toEqual(Array(3).fill(TOO_MANY));
      expect(await saved()).toHaveLength(20);
    });

    it("locks an address after 120 invalid tries, and never a fresh address", async () => {
      for (let i = 0; i < 120; i++) await askQuestionAction({ status: "idle" }, form({ email: "nope" }));
      expect(await askQuestionAction({ status: "idle" }, form())).toEqual(TOO_MANY);
      ip = "192.0.2.250";
      expect(await askQuestionAction({ status: "idle" }, form())).toEqual({ status: "sent" });
    });

    it("counts an IPv6 address as its /64", async () => {
      ip = "2001:db8:1:2::a";
      for (let i = 0; i < 20; i++) expect(await askQuestionAction({ status: "idle" }, form())).toEqual({ status: "sent" });
      ip = "2001:db8:1:2:ffff::b";
      expect(await askQuestionAction({ status: "idle" }, form())).toEqual(TOO_MANY);
      ip = "2001:db8:1:3::a";
      expect(await askQuestionAction({ status: "idle" }, form())).toEqual({ status: "sent" });
    });
  });
});
