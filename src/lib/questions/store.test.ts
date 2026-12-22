import { drizzle } from "drizzle-orm/pglite";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../db/schema";
import { applyMigrations } from "../../db/migrate-sql";
import { testPg } from "../../db/test-pg";
import { QUESTION_MAX, QUESTIONS_PAGE_SIZE } from "./limits";
import {
  countNewQuestions,
  countOldQuestions,
  deleteQuestion,
  deleteQuestions,
  insertQuestion,
  listQuestions,
  pageNumber,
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
      value: { name: "Riley Test", email: "riley@example.com", body: "Line one\nLine two", callTimes: null },
    });
  });

  it("drops control characters, which the database refuses, and keeps line breaks", () => {
    expect(validateQuestion({ name: "Riley\u0000 Test", email: "riley@example.com", body: "One\u0000\r\nTwo\u001b" })).toEqual({
      ok: true,
      value: { name: "Riley Test", email: "riley@example.com", body: "One\nTwo", callTimes: null },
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

  it("asks when the asker is free only when the call box is ticked, and drops the times when it is not", () => {
    const ok = { name: "Riley", email: "riley@example.com", body: "Hi" };
    expect(validateQuestion({ ...ok, call: "1" })).toEqual({ ok: false, errors: { callTimes: "Say when you are free." } });
    expect(validateQuestion({ ...ok, call: "1", callTimes: "   " })).toEqual({ ok: false, errors: { callTimes: "Say when you are free." } });
    expect(validateQuestion({ ...ok, call: "1", callTimes: " Weekday evenings\r\nEST " })).toEqual({ ok: true, value: { ...ok, callTimes: "Weekday evenings\nEST" } });
    expect(validateQuestion({ ...ok, callTimes: "Weekday evenings" })).toEqual({ ok: true, value: { ...ok, callTimes: null } });
    expect(validateQuestion({ ...ok, call: "on", callTimes: "Weekday evenings" })).toEqual({ ok: true, value: { ...ok, callTimes: null } });
    expect(validateQuestion({ ...ok, call: "1", callTimes: "a".repeat(QUESTION_MAX + 1) })).toEqual({ ok: false, errors: { callTimes: expect.stringMatching(/2000/) } });
    expect(validateQuestion({ ...ok, call: "1", callTimes: "\u{1F4AA}".repeat(QUESTION_MAX) })).toMatchObject({ ok: true });
  });

  it("asks for the goal, in its own words, when the call box is ticked", () => {
    const who = { name: "Riley", email: "riley@example.com", callTimes: "Mornings" };
    expect(validateQuestion({ ...who, call: "1" })).toEqual({ ok: false, errors: { body: "Tell me your goal." } });
    expect(validateQuestion({ ...who, call: "1", body: "a".repeat(QUESTION_MAX + 1) })).toEqual({ ok: false, errors: { body: "Keep this under 2000 characters." } });
    expect(validateQuestion({ ...who, body: "a".repeat(QUESTION_MAX + 1) })).toEqual({ ok: false, errors: { body: "Keep your question under 2000 characters." } });
  });
});

describe("questions", () => {
  it("saves a question as new, and the table refuses one over 2000 characters", async () => {
    await insertQuestion(db, { name: "Riley Test", email: "riley@example.com", body: "\u{1F4AA}".repeat(QUESTION_MAX), callTimes: null });
    expect(await countNewQuestions(db)).toBe(1);
    await expect(insertQuestion(db, { name: "Riley Test", email: "riley@example.com", body: "a".repeat(QUESTION_MAX + 1), callTimes: null })).rejects.toThrow();
  });

  it("saves and lists the times of a call asked for, and the table refuses times over 2000 characters", async () => {
    await insertQuestion(db, { name: "Riley Test", email: "riley@example.com", body: "Hi", callTimes: "\u{1F4AA}".repeat(QUESTION_MAX) });
    await insertQuestion(db, { name: "Sam Test", email: "sam@example.com", body: "Hi", callTimes: null });
    const { fresh } = await listQuestions(db);
    expect(fresh.rows.map((q) => [q.name, q.callTimes]).sort()).toEqual([
      ["Riley Test", "\u{1F4AA}".repeat(QUESTION_MAX)],
      ["Sam Test", null],
    ]);
    await expect(insertQuestion(db, { name: "Riley Test", email: "riley@example.com", body: "Hi", callTimes: "a".repeat(QUESTION_MAX + 1) })).rejects.toThrow();
  });

  it("lists new ones oldest first, then answered ones, the latest answered first", async () => {
    await question("Second", new Date(NOW.getTime() - DAY));
    await question("First", new Date(NOW.getTime() - 2 * DAY));
    await question("Answered early", new Date(NOW.getTime() - 9 * DAY), new Date(NOW.getTime() - 8 * DAY));
    await question("Answered late", new Date(NOW.getTime() - 9 * DAY), new Date(NOW.getTime() - DAY));
    const { fresh, answered } = await listQuestions(db);
    expect(fresh.rows.map((q) => q.name)).toEqual(["First", "Second"]);
    expect(fresh).toMatchObject({ total: 2, page: 1, pages: 1 });
    expect(answered.rows.map((q) => q.name)).toEqual(["Answered late", "Answered early"]);
    expect(await countNewQuestions(db)).toBe(2);
  });

  it("gives each list a page at a time, on its own, and the last page when asked past the end", async () => {
    expect(await listQuestions(db, { fresh: 3 })).toEqual({ fresh: { rows: [], total: 0, page: 1, pages: 1 }, answered: { rows: [], total: 0, page: 1, pages: 1 } });
    const n = (i: number) => String(i).padStart(2, "0");
    const all = Array.from({ length: QUESTIONS_PAGE_SIZE + 2 }, (_, i) => i);
    const row = { email: "riley@example.com", body: "Hi" };
    await db.insert(schema.questions).values([
      // All sent at once and saved last first, so only the id settles their order.
      ...[...all].reverse().map((i) => ({ ...row, id: `00000000-0000-4000-8000-0000000000${n(i)}`, name: `New ${n(i)}`, createdAt: NOW })),
      ...all.slice(1).map((i) => ({ ...row, name: `Done ${n(i)}`, createdAt: NOW, answeredAt: new Date(NOW.getTime() - i * 1000) })),
    ]);
    const first = await listQuestions(db);
    expect(first.fresh).toMatchObject({ total: QUESTIONS_PAGE_SIZE + 2, page: 1, pages: 2 });
    expect(first.answered).toMatchObject({ total: QUESTIONS_PAGE_SIZE + 1, page: 1, pages: 2 });
    const later = await listQuestions(db, { fresh: 2 });
    expect([...first.fresh.rows, ...later.fresh.rows].map((q) => q.name)).toEqual(all.map((i) => `New ${n(i)}`));
    expect(later.fresh).toMatchObject({ page: 2, pages: 2 });
    expect(later.answered).toEqual(first.answered);
    const past = await listQuestions(db, { fresh: 99, answered: 99 });
    expect(past.fresh).toEqual(later.fresh);
    expect(past.answered.rows.map((q) => q.name)).toEqual([`Done ${n(QUESTIONS_PAGE_SIZE + 1)}`]);
  });

  it("reads a page number from the address, and anything else as the first", () => {
    expect(pageNumber("3")).toBe(3);
    for (const bad of [undefined, "", "0", "-1", "1.5", "2 ", "x", "9999999", ["2", "3"]]) expect(pageNumber(bad), String(bad)).toBe(1);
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
    expect(await deleteQuestion(db, id, "Riley")).toEqual({ ok: false, message: "Type the asker's name exactly as shown, or the word delete, to confirm." });
    expect(await names()).toEqual(["Riley Test"]);
    expect(await deleteQuestion(db, id, "  riley   TEST ")).toEqual({ ok: true });
    expect(await names()).toEqual([]);
    expect(await audit()).toEqual([{ action: "question.delete", entityId: id, meta: null }]);
    expect(await deleteQuestion(db, id, "Riley Test")).toEqual({ ok: false, message: "That question no longer exists." });
  });
});

describe("deleteQuestions", () => {
  it("deletes the ticked ones once the word delete is typed, with an audit row each, and skips one already gone", async () => {
    const a = await question("Spam one", NOW);
    const b = await question("Spam two", NOW, NOW);
    await question("Riley Test", NOW);
    for (const typed of ["", "Spam one", "delet"]) expect(await deleteQuestions(db, [a, b], typed)).toEqual({ ok: false, message: "Type the word delete to confirm." });
    expect(await names()).toHaveLength(3);
    expect(await audit()).toEqual([]);
    expect(await deleteQuestions(db, [a, a.toUpperCase(), b, "00000000-0000-4000-8000-000000000009"], " Delete ")).toEqual({ ok: true, deleted: 2 });
    expect(await names()).toEqual(["Riley Test"]);
    expect((await audit()).sort((x, y) => (x.entityId === a ? -1 : y.entityId === a ? 1 : 0))).toEqual([
      { action: "question.delete", entityId: a, meta: null },
      { action: "question.delete", entityId: b, meta: null },
    ]);
    expect(await deleteQuestions(db, [a, b], "delete")).toEqual({ ok: false, message: "Those questions no longer exist." });
  });

  it("refuses none, and more than a page", async () => {
    expect(await deleteQuestions(db, [], "delete")).toEqual({ ok: false, message: "Tick the questions to delete." });
    const many = Array.from({ length: QUESTIONS_PAGE_SIZE + 1 }, (_, i) => `00000000-0000-4000-8000-0000000000${String(i).padStart(2, "0")}`);
    expect(await deleteQuestions(db, many, "delete")).toEqual({ ok: false, message: "Delete at most 25 questions at a time." });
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
