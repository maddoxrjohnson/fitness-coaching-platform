// What the public forms (ask, checkout, intake) share to keep what a visitor typed and to show them what to fix.

type Control = { name: string; value: string; type: string; checked?: boolean };

/**
 * What is already in a form's fields, by name: text as typed, and the values of ticked boxes and radios. On a slow phone
 * people type before the page's scripts are ready. React leaves that text in the page while it hydrates, but the form's
 * state is still empty, and its first render after that would wipe the fields. So each form reads this once, in a layout
 * effect (which runs before that render), and starts from it. Empty fields and unticked boxes are left out.
 */
export function typedSoFar(controls: Iterable<unknown>): { text: Record<string, string>; ticked: Record<string, string[]> } {
  const text: Record<string, string> = {};
  const ticked: Record<string, string[]> = {};
  for (const c of controls as Iterable<Control>) {
    if (!c.name || typeof c.value !== "string") continue;
    if (c.type === "checkbox" || c.type === "radio") {
      if (c.checked) (ticked[c.name] ??= []).push(c.value);
    } else if (c.type !== "submit" && c.type !== "button" && c.value) {
      text[c.name] = c.value;
    }
  }
  return { text, ticked };
}

/**
 * Whether this page was opened afresh, not by Back, Forward or a reload, when the browser may fill a form in again by
 * itself. A tick or signature is taken over only then: an agreement is made on the page that is sent, whose text may
 * have changed since.
 */
export function openedAfresh(entries: () => readonly unknown[] = () => performance.getEntriesByType("navigation")): boolean {
  try {
    return (entries()[0] as { type?: string } | undefined)?.type === "navigate";
  } catch {
    return false;
  }
}

/** Only the named fields of `from` that hold text. */
export function pick<K extends string>(names: readonly K[], from: Record<string, unknown>): Partial<Record<K, string>> {
  const out: Partial<Record<K, string>> = {};
  for (const n of names) {
    const v = from[n];
    if (typeof v === "string" && v) out[n] = v;
  }
  return out;
}

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
// A function, as reading window.sessionStorage itself throws where the browser blocks storage.
const tabStore = (): Store => window.sessionStorage;

/**
 * Keeps a form's fields in this browser tab only. The ask and checkout forms do it across the reload they ask for after a
 * failed send (then takeKept removes it), the checkout form also while the visitor is on Stripe's page
 * (src/components/checkout/kept-details.ts); the intake form all along, until it is sent (src/components/intake/draft.ts).
 * Without storage a reload loses them, as it would without this.
 */
export function keepInTab(key: string, values: Record<string, unknown>, store = tabStore): void {
  try {
    store().setItem(key, JSON.stringify(values));
  } catch {}
}

/** What keepInTab left, still there afterwards. */
export function readKept(key: string, store = tabStore): Record<string, unknown> {
  try {
    const kept: unknown = JSON.parse(store().getItem(key) ?? "null");
    return kept && typeof kept === "object" ? (kept as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function forgetKept(key: string, store = tabStore): void {
  try {
    store().removeItem(key);
  } catch {}
}

/** What keepInTab left, once: it is removed as it is read. */
export function takeKept(key: string, store = tabStore): Record<string, unknown> {
  const kept = readKept(key, store);
  forgetKept(key, store);
  return kept;
}

/**
 * After a failed send, focus goes to the first field to fix, brought to the middle of the screen so its label and error
 * show too. With no field to fix it goes to the message by the button (which is an alert, so it is read out either way).
 */
export function focusFirstError(form: ParentNode | null, message: HTMLElement | null): void {
  const field = form?.querySelector<HTMLElement>('[aria-invalid="true"]');
  if (!field) {
    message?.focus();
    return;
  }
  field.focus({ preventScroll: true });
  field.scrollIntoView({ block: "center" });
}
