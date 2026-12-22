import { unstable_rethrow } from "next/navigation";

/** Whether a call has failed since the page loaded, from any of its forms: a link to another page of ours loads none. */
let hasFailed = false;

/**
 * A form's action, with a call that fails in the browser (BotID's script blocked or missing, the network down) turned
 * into `failed`, the form's state asking for a reload, so the page keeps what was typed instead of showing an error page.
 * Next's redirect (to Stripe) arrives as a rejection too, and is passed on. After such a failure the next press reloads
 * the page instead of calling again: BotID leaves its failed script in the page and a second call would wait on it for
 * ever. The same goes for a form opened after the failure, which shows `failed` first, as only then is its text kept
 * for the reload.
 */
export function failSoft<State>(
  action: (prev: State, formData: FormData) => Promise<State>,
  failed: State,
  reload: () => void = () => window.location.reload(),
): (prev: State, formData: FormData) => Promise<State> {
  return async (prev, formData) => {
    if (hasFailed) {
      if (prev !== failed) return failed;
      reload();
      return prev;
    }
    try {
      return await action(prev, formData);
    } catch (err) {
      unstable_rethrow(err);
      hasFailed = true;
      return failed;
    }
  };
}
