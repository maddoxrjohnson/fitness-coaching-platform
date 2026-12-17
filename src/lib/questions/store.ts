import { asc, count, desc, eq, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { auditLog, questions } from "../../db/schema";
import { type Db, rowsOf } from "../../db/types";
import { EMAIL, LIMITS } from "../applications/validate";
import { isDemo } from "../demo";
import { normalName } from "../people/confirm-name";
import { RETENTION_MONTHS, monthsBefore } from "../people/purge";
import { QUESTION_MAX } from "./limits";

export type QuestionInput = { name: string; email: string; body: string };

export type QuestionErrors = Partial<Record<"name" | "email" | "body", string>>;

export type QuestionCheck = { ok: true; value: QuestionInput } | { ok: false; errors: QuestionErrors };

const text = (raw: unknown) => (typeof raw === "string" ? raw.trim() : "");

/** Checks the /ask form: name and email as the checkout form does, and the question. */
export function validateQuestion(raw: Record<string, unknown>): QuestionCheck {
  const errors: QuestionErrors = {};
  const name = text(raw.name).replace(/\s+/g, " ");
  const email = text(raw.email).toLowerCase();
  const body = text(raw.body).replace(/\r\n?/g, "\n");

  if (!name) errors.name = "Enter your name.";
  else if (name.length > LIMITS.name) errors.name = `Keep your name under ${LIMITS.name} characters.`;

  if (!email) errors.email = "Enter your email.";
  else if (email.length > LIMITS.email || !EMAIL.test(email)) errors.email = "Enter a valid email address.";

  if (!body) errors.body = "Write your question.";
  else if ([...body].length > QUESTION_MAX) errors.body = `Keep your question under ${QUESTION_MAX} characters.`;

  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, value: { name, email, body } };
}

/**
 * Saves a question from /ask. Plain SQL naming only these columns, and no RETURNING: the hosted site's role may insert
 * these three and read nothing back (scripts/site-role.sql). Nothing is sent to the asker.
 */
export async function insertQuestion(db: Db, input: QuestionInput): Promise<void> {
  await db.execute(sql`insert into questions (name, email, body) values (${input.name}, ${input.email}, ${input.body})`);
}

export type QuestionRow = { id: string; name: string; email: string; body: string; createdAt: Date; answeredAt: Date | null };

/** Every question: new ones oldest first (the longest waiting at the top), then answered ones, the latest answered first. */
export async function listQuestions(db: Db): Promise<{ fresh: QuestionRow[]; answered: QuestionRow[] }> {
  const cols = { id: questions.id, name: questions.name, email: questions.email, body: questions.body, createdAt: questions.createdAt, answeredAt: questions.answeredAt };
  const fresh = await db.select(cols).from(questions).where(isNull(questions.answeredAt)).orderBy(asc(questions.createdAt), asc(questions.id));
  const answered = await db.select(cols).from(questions).where(isNotNull(questions.answeredAt)).orderBy(desc(questions.answeredAt), asc(questions.id));
  return { fresh, answered };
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

export type DeleteQuestionResult = { ok: true } | { ok: false; message: string };

/** Deletes one question once its asker's name is typed to confirm, with an audit row holding the id only. */
export async function deleteQuestion(db: Db, id: string, confirmName: string): Promise<DeleteQuestionResult> {
  return db.transaction(async (tx): Promise<DeleteQuestionResult> => {
    const [q] = await tx.select({ name: questions.name }).from(questions).where(eq(questions.id, id)).for("update");
    if (!q) return { ok: false, message: "That question no longer exists." };
    if (normalName(confirmName) !== normalName(q.name)) return { ok: false, message: "Type the asker's name exactly as shown to confirm." };
    await tx.delete(questions).where(eq(questions.id, id));
    await tx.insert(auditLog).values({ action: "question.delete", entity: "question", entityId: id, meta: null });
    return { ok: true };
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

/**
 * The purge the Questions page runs as it loads. Never in the demo (its data is generated and its clock frozen). A
 * failure is logged and the page goes on. Returns the count, or null when it did not run or failed.
 */
export async function purgeOnQuestionsLoad(db: Db, now: Date): Promise<number | null> {
  if (isDemo()) return null;
  try {
    return await purgeOldQuestions(db, now);
  } catch (err) {
    console.error("question purge failed", { error: err instanceof Error ? err.name : "unknown" });
    return null;
  }
}
