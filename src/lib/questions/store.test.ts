import { drizzle } from "drizzle-orm/pglite";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../db/schema";
import { applyMigrations } from "../../db/migrate-sql";
import { testPg } from "../../db/test-pg";
import { QUESTION_MAX } from "./limits";
import {
  countNewQuestions,
  countOldQuestions,
  deleteQuestion,
  insertQuestion,
  listQuestions,
  purgeOldQuestions,
  purgeOnQuestionsLoad,
  setQuestionAnswered,
  validateQuestion,
} from "./store";

// Fictional people only: example.com addresses.
const NOW = new Date("2026-11-15T15:00:00Z");
const DAY = 86_400_000;

let db: ReturnType<typeof drizzle<typeof schema>>;

beforeAll(async () => {
  const pg = testPg();
  await applyMigrations((s) => pg.exec(s));
  db = drizzle(pg, { schema });
});

beforeEach(async () => {
  vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db"); // not the demo
  for (const t of [schema.questions, schema.auditLog]) await db.delete(t);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function question(name: string, createdAt: Date, answeredAt: Date | null = null) {
  const [q] = await db.insert(schema.questions).values({ name, email: "riley@example.com", body: "Do you coach beginners?", createdAt, answeredAt }).returning({ id: schema.questions.id });
  return q.id;
}

const names = async () => (await db.select({ name: schema.questions.name }).from(schema.questions)).map((q) => q.name).sort();
const audit = () => db.select({ action: schema.auditLog.action, entityId: schema.auditLog.entityId, meta: schema.auditLog.meta }).from(schema.auditLog);

describe("validateQuestion", () => {
  it("trims and tidies the fields and lowercases the email", () => {
    expect(validateQuestion({ name: "  Riley   Test ", email: " Riley@Example.com ", body: " Line one\r\nLine two " })).toEqual({
      ok: true,
      value: { name: "Riley Test", email: "riley@example.com", body: "Line one\nLine two" },
    });
  });

  it("asks for each missing field", () => {
    expect(validateQuestion({})).toEqual({ ok: false, errors: { name: "Enter your name.", email: "Enter your email.", body: "Write your question." } });
    expect(validateQuestion({ name: 1, email: null, body: ["x"] })).toMatchObject({ ok: false, errors: { name: expect.any(String), email: expect.any(String), body: expect.any(String) } });
  });

  it("refuses a bad email and over-long fields, counting the question in characters as the table does", () => {
    const ok = { name: "Riley", email: "riley@example.com" };
    expect(validateQuestion({ ...ok, email: "not an email", body: "Hi" })).toMatchObject({ ok: false, errors: { email: "Enter a valid email address." } });
    expect(validateQuestion({ ...ok, name: "a".repeat(81), body: "Hi" })).toMatchObject({ ok: false, errors: { name: expect.stringMatching(/80/) } });
    expect(validateQuestion({ ...ok, body: "a".repeat(QUESTION_MAX + 1) })).toMatchObject({ ok: false, errors: { body: expect.stringMatching(/2000/) } });
    // 2000 emoji are 4000 UTF-16 units but 2000 characters: allowed, and the table's check agrees.
    expect(validateQuestion({ ...ok, body: "\u{1F4AA}".repeat(QUESTION_MAX) })).toMatchObject({ ok: true });
  });
});

describe("questions", () => {
  it("saves a question as new, and the table refuses one over 2000 characters", async () => {
    await insertQuestion(db, { name: "Riley Test", email: "riley@example.com", body: "\u{1F4AA}".repeat(QUESTION_MAX) });
    expect(await countNewQuestions(db)).toBe(1);
    await expect(insertQuestion(db, { name: "Riley Test", email: "riley@example.com", body: "a".repeat(QUESTION_MAX + 1) })).rejects.toThrow();
  });

  it("lists new ones oldest first, then answered ones, the latest answered first", async () => {
    await question("Second", new Date(NOW.getTime() - DAY));
    await question("First", new Date(NOW.getTime() - 2 * DAY));
    await question("Answered early", new Date(NOW.getTime() - 9 * DAY), new Date(NOW.getTime() - 8 * DAY));
    await question("Answered late", new Date(NOW.getTime() - 9 * DAY), new Date(NOW.getTime() - DAY));
    const { fresh, answered } = await listQuestions(db);
    expect(fresh.map((q) => q.name)).toEqual(["First", "Second"]);
    expect(answered.map((q) => q.name)).toEqual(["Answered late", "Answered early"]);
    expect(await countNewQuestions(db)).toBe(2);
  });

  it("marks a question answered and back, with an audit row holding the id only", async () => {
    const id = await question("Riley Test", new Date(NOW.getTime() - DAY));
    expect(await setQuestionAnswered(db, id, true, NOW)).toBe(true);
    expect(await countNewQuestions(db)).toBe(0);
    expect(await setQuestionAnswered(db, id, true, NOW)).toBe(true); // already answered: no second row
    expect(await setQuestionAnswered(db, id, false, NOW)).toBe(true);
    expect(await countNewQuestions(db)).toBe(1);
    expect(await audit()).toEqual([
      { action: "question.answered", entityId: id, meta: null },
      { action: "question.reopened", entityId: id, meta: null },
    ]);
    expect(await setQuestionAnswered(db, "00000000-0000-4000-8000-000000000009", true, NOW)).toBe(false);
  });

  it("deletes only once the asker's name is typed, with an audit row holding the id only", async () => {
    const id = await question("Riley Test", new Date(NOW.getTime() - DAY));
    expect(await deleteQuestion(db, id, "Riley")).toEqual({ ok: false, message: "Type the asker's name exactly as shown to confirm." });
    expect(await names()).toEqual(["Riley Test"]);
    expect(await deleteQuestion(db, id, "  riley   TEST ")).toEqual({ ok: true });
    expect(await names()).toEqual([]);
    expect(await audit()).toEqual([{ action: "question.delete", entityId: id, meta: null }]);
    expect(await deleteQuestion(db, id, "Riley Test")).toEqual({ ok: false, message: "That question no longer exists." });
  });
});

describe("purgeOldQuestions", () => {
  it("deletes questions over 12 calendar months old, answered or not, with one count-only audit row", async () => {
    await question("Old answered", new Date(NOW.getTime() - 400 * DAY), new Date(NOW.getTime() - 399 * DAY));
    await question("Old new", new Date("2025-11-15T14:59:59Z"));
    await question("Exactly 12 months", new Date("2025-11-15T15:00:00Z"));
    await question("Recent", new Date(NOW.getTime() - DAY));
    expect(await countOldQuestions(db, NOW)).toBe(2);
    expect(await purgeOldQuestions(db, NOW)).toBe(2);
    expect(await names()).toEqual(["Exactly 12 months", "Recent"]);
    expect(await audit()).toEqual([{ action: "question.purge", entityId: null, meta: { count: 2 } }]);
    expect(await purgeOldQuestions(db, NOW)).toBe(0);
    expect(await audit()).toHaveLength(1);
  });

  it("runs on the Questions page's load outside the demo, never in it", async () => {
    await question("Old", new Date(NOW.getTime() - 400 * DAY));
    vi.stubEnv("DATABASE_URL", "");
    expect(await purgeOnQuestionsLoad(db, NOW)).toBeNull();
    expect(await names()).toEqual(["Old"]);
    vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
    expect(await purgeOnQuestionsLoad(db, NOW)).toBe(1);
    expect(await names()).toEqual([]);
  });

  it("logs only the error's name when the purge fails on load, and the page goes on", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = { transaction: async () => { throw new TypeError("failed for riley@example.com"); } } as unknown as typeof db;
    expect(await purgeOnQuestionsLoad(broken, NOW)).toBeNull();
    expect(log.mock.calls).toEqual([["question purge failed", { error: "TypeError" }]]);
  });
});
