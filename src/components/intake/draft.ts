import { forgetKept, keepInTab, readKept } from "@/components/form/keep-typed";
import type { IntakeState } from "@/app/intake/actions";
import { QUESTIONS_V1 } from "@/lib/intake/questions";
import type { IntakeLinkState } from "@/lib/intake/submit";

/** Answers as the intake form keeps them, by question id. */
export type Values = Record<string, string | string[]>;

/**
 * The unsent answers of one intake link, kept in this browser tab only, so a reload doesn't wipe them. They are health
 * answers: kept under a key that isn't the link's token (intakeDraftKey), never written anywhere else, and removed once
 * the intake is sent or its link is closed. The waiver's tick and signature are never part of it: they are given on the
 * page that is sent.
 */
export function keepDraft(key: string, values: Values, store?: Parameters<typeof keepInTab>[2]): void {
  const answered = Object.fromEntries(Object.entries(values).filter(([, v]) => v.length));
  if (Object.keys(answered).length) keepInTab(key, answered, store);
  else forgetKept(key, store);
}

/** Whether a link in this state takes no form any more, so its draft goes; while a payment confirms, the form comes back. */
export function draftIsOver(state: IntakeLinkState | "error"): boolean {
  return state !== "form" && state !== "confirming" && state !== "error";
}

/** The same for the form's own result. */
export function resultIsOver(result: IntakeState): boolean {
  return result.status === "sent" || (result.status === "closed" && draftIsOver(result.state));
}

type Action = (prev: IntakeState, formData: FormData) => Promise<IntakeState>;

/**
 * The action, removing the draft as soon as its result says so. The form's effect alone would miss it when the visitor
 * opens another page while it sends: Next keeps the form's page hidden then, and a hidden page's effects don't run.
 */
export function forgetWhenOver(action: Action, key: string, store?: Parameters<typeof forgetKept>[1]): Action {
  return async (prev, formData) => {
    const result = await action(prev, formData);
    if (resultIsOver(result)) forgetKept(key, store);
    return result;
  };
}

/** The draft, with only answers the form can hold: it may be from before a release that changed the questions. */
export function readDraft(key: string, store?: Parameters<typeof readKept>[1]): Values {
  const kept = readKept(key, store);
  const out: Values = {};
  for (const q of QUESTIONS_V1) {
    const v = kept[q.id];
    if (q.kind === "multi") {
      const picked = Array.isArray(v) ? q.options.map((o) => o.value).filter((o) => v.includes(o)) : [];
      if (picked.length) out[q.id] = picked;
    } else if (typeof v === "string" && v && (q.kind !== "choice" || q.options.some((o) => o.value === v))) {
      out[q.id] = v;
    }
  }
  return out;
}

/** The draft with what was filled in before the page was ready on top: that wins, and ticked days are added to the draft's. */
export function withTyped(draft: Values, typed: Values): Values {
  const out = { ...draft, ...typed };
  for (const [id, v] of Object.entries(typed)) {
    const was = draft[id];
    if (Array.isArray(v) && Array.isArray(was)) out[id] = [...new Set([...was, ...v])];
  }
  return out;
}
