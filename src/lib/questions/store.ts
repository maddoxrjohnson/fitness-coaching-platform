import { asc, count, desc, eq, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { auditLog, questions } from "../../db/schema";
import { type Db, rowsOf } from "../../db/types";
import { EMAIL, LIMITS, fieldText as text } from "../applications/validate";
import { confirmsDelete, isDeleteWord } from "../people/confirm-name";
import { RETENTION_MONTHS, monthsBefore, purgeOnLoad } from "../people/purge";
import { QUESTION_MAX, QUESTIONS_PAGE_SIZE } from "./limits";

/** `callTimes` is when the asker is free for the free call they ticked for; null when they asked for no call. */
type QuestionInput = { name: string; email: string; body: string; callTimes: string | null };

export type QuestionErrors = Partial<Record<"name" | "email" | "body" | "callTimes", string>>;

type QuestionCheck = { ok: true; value: QuestionInput } | { ok: false; errors: QuestionErrors };

/**
 * Checks the /ask form: name and email as the checkout form does, the question, and, when the free call box is ticked
 * (`call` is "1"), when the asker is free. Unticked, any times sent are dropped.
 */
export function validateQuestion(raw: Record<string, unknown>): QuestionCheck {
  const errors: QuestionErrors = {};
  const name = text(raw.name).replace(/\s+/g, " ");
  const email = text(raw.email).toLowerCase();
  const body = text(raw.body);
  const call = raw.call === "1";
  const callTimes = call ? text(raw.callTimes) : "";

  if (!name) errors.name = "Enter your name.";
  else if (name.length > LIMITS.name) errors.name = `Keep your name under ${LIMITS.name} characters.`;

  if (!email) errors.email = "Enter your email.";
  else if (email.length > LIMITS.email || !EMAIL.test(email)) errors.email = "Enter a valid email address.";

  // With the call box ticked the field asks for their goal (src/components/ask/AskForm.tsx), so its messages say so.
  if (!body) errors.body = call ? "Tell me your goal." : "Write your question.";
  else if ([...body].length > QUESTION_MAX) errors.body = call ? `Keep this under ${QUESTION_MAX} characters.` : `Keep your question under ${QUESTION_MAX} characters.`;

  if (call && !callTimes) errors.callTimes = "Say when you are free.";
  else if ([...callTimes].length > QUESTION_MAX) errors.callTimes = `Keep this under ${QUESTION_MAX} characters.`;

  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, value: { name, email, body, callTimes: call ? callTimes : null } };
}

/**
 * Saves a question from /ask. Plain SQL naming only these columns, and no RETURNING: the hosted site's role may insert
 * these four and read nothing back (scripts/site-role.sql). Nothing is sent to the asker.
 */
export async function insertQuestion(db: Db, input: QuestionInput): Promise<void> {
  await db.execute(sql`insert into questions (name, email, body, call_times) values (${input.name}, ${input.email}, ${input.body}, ${input.callTimes})`);
}

export type QuestionRow = { id: string; name: string; email: string; body: string; callTimes: string | null; createdAt: Date; answeredAt: Date | null };

/** One page of a list: its rows, how many the whole list holds, and which page of how many this is (from 1). */
export type QuestionPage = { rows: QuestionRow[]; total: number; page: number; pages: number };

/** A page number from the address: a whole number from 1, anything else is 1. */
export const pageNumber = (raw: unknown): number => (typeof raw === "string" && /^[1-9][0-9]{0,5}$/.test(raw) ? Number(raw) : 1);

/**
 * One page of the new questions, oldest first (the longest waiting at the top), and one of the answered ones, the
 * latest answered first. A page past the end gives the last one.
 */
export async function listQuestions(db: Db, at: { fresh?: number; answered?: number } = {}): Promise<{ fresh: QuestionPage; answered: QuestionPage }> {
  const cols = { id: questions.id, name: questions.name, email: questions.email, body: questions.body, callTimes: questions.callTimes, createdAt: questions.createdAt, answeredAt: questions.answeredAt };
  const [n] = await db.select({ fresh: sql<number>`(count(*) filter (where ${questions.answeredAt} is null))::int`, answered: count(questions.answeredAt) }).from(questions);
  const span = (total: number, wanted = 1) => {
    const pages = Math.max(1, Math.ceil(total / QUESTIONS_PAGE_SIZE));
    return { total, pages, page: Math.min(Math.max(1, wanted), pages) };
  };
  const f = span(n.fresh, at.fresh);
  const a = span(n.answered, at.answered);
  const from = (page: number) => (page - 1) * QUESTIONS_PAGE_SIZE;
  const fresh = await db.select(cols).from(questions).where(isNull(questions.answeredAt)).orderBy(asc(questions.createdAt), asc(questions.id)).limit(QUESTIONS_PAGE_SIZE).offset(from(f.page));
  const answered = await db.select(cols).from(questions).where(isNotNull(questions.answeredAt)).orderBy(desc(questions.answeredAt), asc(questions.id)).limit(QUESTIONS_PAGE_SIZE).offset(from(a.page));
  return { fresh: { ...f, rows: fresh }, answered: { ...a, rows: answered } };
}

/** How many questions are not marked answered, for the nav badge. */
export async function countNewQuestions(db: Db): Promise<number> {
  const [row] = await db.select({ n: count() }).from(questions).where(isNull(questions.answeredAt));
  return row?.n ?? 0;
}

/**
 * Marks a question answered (or, with `answered` false, new again), with an audit row holding the id only. Returns
 * false when the question no longer exists.
 */
export async function setQuestionAnswered(db: Db, id: string, answered: boolean, now: Date): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [q] = await tx.select({ answeredAt: questions.answeredAt }).from(questions).where(eq(questions.id, id)).for("update");
    if (!q) return false;
    if ((q.answeredAt !== null) === answered) return true;
    await tx.update(questions).set({ answeredAt: answered ? now : null }).where(eq(questions.id, id));
    await tx.insert(auditLog).values({ action: answered ? "question.answered" : "question.reopened", entity: "question", entityId: id, meta: null });
    return true;
  });
}

type DeleteQuestionResult = { ok: true } | { ok: false; message: string };

/** Deletes one question once its asker's name (or the word delete) is typed to confirm, with an audit row holding the id only. */
export async function deleteQuestion(db: Db, id: string, confirmName: string): Promise<DeleteQuestionResult> {
  return db.transaction(async (tx): Promise<DeleteQuestionResult> => {
    const [q] = await tx.select({ name: questions.name }).from(questions).where(eq(questions.id, id)).for("update");
    if (!q) return { ok: false, message: "That question no longer exists." };
    if (!confirmsDelete(confirmName, q.name)) return { ok: false, message: "Type the asker's name exactly as shown, or the word delete, to confirm." };
    await tx.delete(questions).where(eq(questions.id, id));
    await tx.insert(auditLog).values({ action: "question.delete", entity: "question", entityId: id, meta: null });
    return { ok: true };
  });
}

type DeleteQuestionsResult = { ok: true; deleted: number } | { ok: false; message: string };

/**
 * Deletes the questions ticked on one page of a list, once the word "delete" is typed, with an audit row for each
 * holding its id only, as a single delete writes. One already gone is skipped.
 */
export async function deleteQuestions(db: Db, ids: readonly string[], confirm: string): Promise<DeleteQuestionsResult> {
  const wanted = [...new Set(ids.map((id) => id.toLowerCase()))];
  if (wanted.length === 0) return { ok: false, message: "Tick the questions to delete." };
  if (wanted.length > QUESTIONS_PAGE_SIZE) return { ok: false, message: `Delete at most ${QUESTIONS_PAGE_SIZE} questions at a time.` };
  if (!isDeleteWord(confirm)) return { ok: false, message: "Type the word delete to confirm." };
  return db.transaction(async (tx): Promise<DeleteQuestionsResult> => {
    const gone = await tx.delete(questions).where(inArray(questions.id, wanted)).returning({ id: questions.id });
    if (gone.length === 0) return { ok: false, message: "Those questions no longer exist." };
    await tx.insert(auditLog).values(gone.map((q) => ({ action: "question.delete", entity: "question", entityId: q.id, meta: null })));
    return { ok: true, deleted: gone.length };
  });
}

/** Questions that arrived more than 12 calendar months before `now`, as the privacy policy promises. */
const oldQuestions = (now: Date) => lt(questions.createdAt, monthsBefore(now, RETENTION_MONTHS));

/** How many questions `purgeOldQuestions` would delete now (for a dry run). */
export async function countOldQuestions(db: Db, now: Date): Promise<number> {
  const [r] = await db.select({ n: count() }).from(questions).where(oldQuestions(now));
  return r.n;
}

/**
 * Deletes questions that arrived more than 12 calendar months before `now`, answered or not, with one `question.purge`
 * audit row holding the count only (none when nothing was deleted). Returns the count. Through site_purge_questions
 * (drizzle/0031_questions.sql): the hosted site's role holds no DELETE on questions.
 *
 * Runs when the Questions page loads (`purgeOnQuestionsLoad`), from the daily cron (`/api/cron/purge`) and from
 * `scripts/purge.ts`.
 */
export async function purgeOldQuestions(db: Db, now: Date): Promise<number> {
  return db.transaction(async (tx) => {
    const res = await tx.execute(sql`select site_purge_questions(${monthsBefore(now, RETENTION_MONTHS).toISOString()}::timestamptz) as n`);
    const n = rowsOf<{ n: number }>(res)[0].n;
    if (n > 0) await tx.insert(auditLog).values({ action: "question.purge", entity: "question", entityId: null, meta: { count: n } });
    return n;
  });
}

/** The purge the Questions page runs as it loads. */
export const purgeOnQuestionsLoad = (db: Db, now: Date) => purgeOnLoad("question", purgeOldQuestions, db, now);
