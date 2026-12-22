"use server";

import { headers } from "next/headers";
import { getDb } from "@/db/client";
import { addressBlock, clientKey, createMemoryRateLimiter } from "@/lib/auth/rate-limit";
import { isCoachOnly, isDemo } from "@/lib/demo";
import { errorFields } from "@/lib/log/error-fields";
import { reportSiteFailure } from "@/lib/log/site-failure";
import { type QuestionErrors, insertQuestion, validateQuestion } from "@/lib/questions/store";
import { passesBotCheck } from "@/lib/site/bot-check";
import { honeypotOf } from "@/lib/site/honeypot";

export type AskState =
  | { status: "idle" }
  | { status: "error"; message: string; errors: QuestionErrors }
  | { status: "sent" }
  | { status: "demo" };

// As the checkout action (src/app/checkout/actions.ts): valid posts that reach the bot check, 20 an hour per address (an
// IPv6 address counting as its /64; phones on one carrier share an address, so it must leave room for many people), and
// a looser limit for invalid tries so fixing typos never locks anyone out. Per instance only, with no overall cap; BotID
// stands against many addresses at once.
const sent = createMemoryRateLimiter({ perKey: 20, windowMs: 60 * 60 * 1000 });
const invalid = createMemoryRateLimiter({ perKey: 120, windowMs: 60 * 60 * 1000 });

// `call` is "1" when the free call box is ticked; `callTimes` is kept only then (validateQuestion).
const FIELD_NAMES = ["name", "email", "body", "call", "callTimes"];

// In the words of what was sent: a question, or a free call request (the call box ticked).
const unavailableFor = (call: boolean): AskState => ({ status: "error", message: `${call ? "Requests" : "Questions"} cannot be sent right now. Try again later.`, errors: {} });

const tooManyFor = (call: boolean): AskState => ({ status: "error", message: `Too many ${call ? "requests" : "questions"} right now. Try again later.`, errors: {} });

// A public endpoint. The question is saved for the coach to read; nothing is ever emailed or sent to the asker.
export async function askQuestionAction(_prev: AskState, formData: FormData): Promise<AskState> {
  const call = formData.get("call") === "1";
  const unavailable = unavailableFor(call);
  const tooMany = tooManyFor(call);
  // The coach-only copy has no question page; its proxy closes it, and this guard stays in case that changes.
  if (isCoachOnly()) return unavailable;
  // Hidden field that people never see; a filled one is a bot, which is quietly turned away.
  if (honeypotOf(formData) !== "") return unavailable;

  const h = await headers();
  const key = addressBlock(clientKey(h));
  if (sent.isLocked(key) || invalid.isLocked(key)) return tooMany;

  const values = Object.fromEntries(FIELD_NAMES.map((n) => [n, typeof formData.get(n) === "string" ? String(formData.get(n)) : ""]));
  const checked = validateQuestion(values);
  if (!checked.ok) {
    invalid.recordFailure(key);
    return { status: "error", message: "Fix the highlighted fields.", errors: checked.errors };
  }

  // The open demo is shared by every visitor, so never keep real details.
  if (isDemo()) return { status: "demo" };

  // Checked again and counted with no await since the check above, and before the bot check, so refused bots use up
  // the limit too.
  if (sent.isLocked(key)) return tooMany;
  sent.recordFailure(key);

  if (!(await passesBotCheck("question", "question"))) return unavailable;

  try {
    await insertQuestion(await getDb(), checked.value);
  } catch (err) {
    // The error name and code only (errorFields): messages can repeat what was typed.
    console.error("question failed", errorFields(err));
    reportSiteFailure("question", err);
    return unavailable;
  }
  return { status: "sent" };
}
