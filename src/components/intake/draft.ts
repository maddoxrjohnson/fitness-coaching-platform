import { forgetKept, keepInTab, readKept } from "@/components/form/keep-typed";
import type { IntakeState } from "@/app/intake/actions";
import { DATE_PARTS, datePartNames, type DatePart, MAX_AGE_YEARS, QUESTIONS } from "@/lib/intake/questions";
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

/** What each menu of a date question offers: a month 1-12, a day 1-31, a year from `thisYear` back MAX_AGE_YEARS. */
const datePartOk = (thisYear: number): Record<DatePart, (v: string) => boolean> => ({
  month: (v) => /^(?:[1-9]|1[0-2])$/.test(v),
  day: (v) => /^(?:[1-9]|[12]\d|3[01])$/.test(v),
  year: (v) => /^\d{4}$/.test(v) && Number(v) <= thisYear && Number(v) >= thisYear - MAX_AGE_YEARS,
});

/**
 * The draft, with only answers the form can hold: it may be from before a release that changed the questions, or from
 * a page whose year menu began at another year (`thisYear`, the newest year the menu offers now).
 */
export function readDraft(key: string, thisYear: number, store?: Parameters<typeof readKept>[1]): Values {
  const kept = readKept(key, store);
  const out: Values = {};
  const ok = datePartOk(thisYear);
  for (const q of QUESTIONS) {
    const v = kept[q.id];
    if (q.kind === "date") {
      // Each menu by its own field name, as the form keeps them.
      const names = datePartNames(q.id);
      for (const p of DATE_PARTS) {
        const part = kept[names[p]];
        if (typeof part === "string" && ok[p](part)) out[names[p]] = part;
      }
    } else if (q.kind === "multi") {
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
