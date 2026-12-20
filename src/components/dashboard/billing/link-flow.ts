import type { FindState, PreviewState } from "@/app/app/billing-link-actions";

export type Found = Extract<FindState, { status: "done" }>;
export type Preview = Extract<PreviewState, { status: "done" }>;
export type Step = "closed" | "find" | "preview" | "done";

/**
 * The Link to Stripe flow's state, kept apart from the component so each step's rules can be tested without a browser.
 * Every request gets a number (`seq`); only the answer to the latest one counts, so an older answer arriving late never
 * overwrites newer choices or months. The state belongs to one client: an answer for another one is dropped.
 */
export type FlowState = {
  clientId: string;
  step: Step;
  /** The heading of the flow that was opened ("Link to Stripe" or "Refresh from Stripe"), kept until it closes. */
  title: string;
  error: string | null;
  found: Found | null;
  customerId: string | null;
  guests: string[];
  pasted: string;
  preview: Preview | null;
  /** What each one-off's months box holds, as typed. */
  monthsText: Record<string, string>;
  saved: string | null;
  /** The latest request's number; answers to older ones are ignored. */
  seq: number;
};

export type FlowAction =
  | { type: "request"; clientId: string; seq: number; title?: string }
  | { type: "found"; clientId: string; seq: number; found: Found }
  | { type: "previewed"; clientId: string; seq: number; preview: Preview }
  | { type: "saved"; clientId: string; seq: number; message: string }
  | { type: "failed"; clientId: string; seq: number; message: string }
  | { type: "pick"; customerId: string | null }
  | { type: "toggle"; sessionId: string; on: boolean }
  | { type: "paste"; text: string }
  | { type: "months"; id: string; text: string }
  | { type: "back" }
  | { type: "close" };

export const initialFlow = (clientId: string): FlowState => ({
  clientId,
  step: "closed",
  title: "",
  error: null,
  found: null,
  customerId: null,
  guests: [],
  pasted: "",
  preview: null,
  monthsText: {},
  saved: null,
  seq: 0,
});

/** The state to show for this client: a state left from another client is never shown or acted on. */
export const flowFor = (state: FlowState, clientId: string): FlowState => (state.clientId === clientId ? state : initialFlow(clientId));

/** A months box's value as a whole number from 1 to 48, or null. */
export const monthsValue = (v: string) => (/^\d{1,2}$/.test(v.trim()) && Number(v) >= 1 && Number(v) <= 48 ? Number(v) : null);

/** The boxes that hold a valid number, as numbers; the others are left out. */
export function validMonths(text: Record<string, string>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [id, v] of Object.entries(text)) {
    const m = monthsValue(v);
    if (m !== null) out[id] = m;
  }
  return out;
}

/** Every box valid, as numbers; null while any is not. */
export function allMonths(text: Record<string, string>): Record<string, number> | null {
  const valid = validMonths(text);
  return Object.keys(valid).length === Object.keys(text).length ? valid : null;
}

/**
 * What the flow does with an edit to a months box. Refused while Save runs (an edit then would start a newer preview
 * and drop Save's answer). Accepted while a preview runs (else the second digit of "12" is lost); its newer preview
 * replaces the running one. `preview` is the months to preview again, with the edit in, once every box is valid; else
 * null.
 */
export function monthsEdit(
  monthsText: Record<string, string>,
  id: string,
  text: string,
  saving: boolean,
): { accept: boolean; preview: Record<string, number> | null } {
  if (saving) return { accept: false, preview: null };
  return { accept: true, preview: allMonths({ ...monthsText, [id]: text }) };
}

/**
 * Whether the preview shown is the one for the boxes as they are now: every box valid and the same months the preview
 * was worked out with. Only then may Save run, so what it writes is what the coach saw.
 */
export function previewCurrent(state: FlowState): boolean {
  if (!state.preview) return false;
  const months = allMonths(state.monthsText);
  if (!months) return false;
  const shown = state.preview.months;
  const keys = Object.keys(shown);
  return keys.length === Object.keys(months).length && keys.every((k) => months[k] === shown[k]);
}

/** A customer that can be chosen: not linked to another client, and the client's own when it already has one. */
const choosable = (found: Found, id: string) => found.customers.some((c) => c.id === id && c.linkedTo === null) && (!found.fixedCustomerId || found.fixedCustomerId === id);

export function flowReducer(state: FlowState, action: FlowAction): FlowState {
  switch (action.type) {
    case "request": {
      // A request for another client starts that client's flow afresh.
      const base = state.clientId === action.clientId ? state : initialFlow(action.clientId);
      return { ...base, seq: action.seq, error: null, ...(action.title ? { title: action.title } : {}) };
    }
    case "found": {
      if (action.clientId !== state.clientId || action.seq !== state.seq) return state;
      const f = action.found;
      // The client's own customer is fixed; else the one searched for, then the one already chosen, while choosable.
      const customerId = [f.fixedCustomerId, f.searchedId, state.customerId].find((id): id is string => Boolean(id) && choosable(f, id!)) ?? null;
      const guests = state.guests.filter((id) => f.guestPayments.some((g) => g.sessionId === id && !g.recorded && !g.recordedElsewhere));
      return { ...state, found: f, customerId, guests, step: "find" };
    }
    case "previewed": {
      if (action.clientId !== state.clientId || action.seq !== state.seq) return state;
      // On the preview step boxes keep what they hold, valid or not (the coach may be mid-edit; the answer only echoes
      // months already sent); only a one-off new to the preview gets its guess. Coming from the find step (Back, then
      // Preview), an invalid box was left out of the request, so it takes the server's months and Save can open.
      const fromFind = state.step !== "preview";
      const monthsText: Record<string, string> = {};
      for (const [id, m] of Object.entries(action.preview.months)) {
        const typed = state.monthsText[id];
        monthsText[id] = typed === undefined || (fromFind && monthsValue(typed) === null) ? String(m) : typed;
      }
      return { ...state, preview: action.preview, monthsText, step: "preview" };
    }
    case "saved":
      if (action.clientId !== state.clientId || action.seq !== state.seq) return state;
      return { ...state, saved: action.message, step: "done" };
    case "failed":
      if (action.clientId !== state.clientId || action.seq !== state.seq) return state;
      return { ...state, error: action.message };
    case "pick":
      return { ...state, customerId: action.customerId };
    case "toggle":
      return { ...state, guests: action.on ? [...new Set([...state.guests, action.sessionId])] : state.guests.filter((id) => id !== action.sessionId) };
    case "paste":
      return { ...state, pasted: action.text };
    case "months":
      return { ...state, monthsText: { ...state.monthsText, [action.id]: action.text } };
    case "back":
      return { ...state, step: "find", error: null };
    case "close":
      // A new number, so an answer still on its way to the closed flow is ignored.
      return { ...initialFlow(state.clientId), seq: state.seq + 1 };
  }
}
