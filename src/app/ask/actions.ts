"use server";

import { checkBotId } from "botid/server";
import { headers } from "next/headers";
import { getDb } from "@/db/client";
import { addressBlock, clientKey, createMemoryRateLimiter } from "@/lib/auth/rate-limit";
import { isCoachOnly, isDemo } from "@/lib/demo";
import { reportSiteFailure } from "@/lib/log/site-failure";
import { type QuestionErrors, insertQuestion, validateQuestion } from "@/lib/questions/store";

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

const FIELD_NAMES = ["name", "email", "body"];

const UNAVAILABLE = "Questions cannot be sent right now. Try again later.";

const TOO_MANY: AskState = { status: "error", message: "Too many questions right now. Try again later.", errors: {} };

// A public endpoint. The question is saved for the coach to read; nothing is ever emailed or sent to the asker.
export async function askQuestionAction(_prev: AskState, formData: FormData): Promise<AskState> {
  // The coach-only copy has no question page; its proxy closes it, and this guard stays in case that changes.
  if (isCoachOnly()) return { status: "error", message: UNAVAILABLE, errors: {} };
  // Hidden field that people never see; a filled one is a bot, which is quietly turned away.
  if (String(formData.get("company_url_2") ?? "") !== "") return { status: "error", message: UNAVAILABLE, errors: {} };

  const h = await headers();
  const key = addressBlock(clientKey(h));
  if (sent.isLocked(key) || invalid.isLocked(key)) return TOO_MANY;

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
  if (sent.isLocked(key)) return TOO_MANY;
  sent.recordFailure(key);

  // Vercel BotID (Basic): instrumentation-client.ts adds its headers to this action's POST to /ask. Bots get the same
  // message as everyone else, and a failed check (off Vercel, say) refuses too. In `next dev` it answers human.
  let bot: boolean;
  try {
    bot = (await checkBotId()).isBot;
  } catch (err) {
    console.error("question bot check failed", { error: err instanceof Error ? err.name : "unknown" });
    reportSiteFailure("question", err);
    return { status: "error", message: UNAVAILABLE, errors: {} };
  }
  if (bot) {
    console.warn("question refused: bot");
    return { status: "error", message: UNAVAILABLE, errors: {} };
  }

  try {
    await insertQuestion(await getDb(), checked.value);
  } catch (err) {
    // The error name, and a string code (a SQLSTATE) only: messages can repeat what was typed.
    const code = (err as { code?: unknown } | null)?.code;
    console.error("question failed", { error: err instanceof Error ? err.name : "unknown", ...(typeof code === "string" ? { code } : {}) });
    reportSiteFailure("question", err);
    return { status: "error", message: UNAVAILABLE, errors: {} };
  }
  return { status: "sent" };
}
