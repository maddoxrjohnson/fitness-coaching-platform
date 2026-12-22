import { unstable_rethrow } from "next/navigation";
import { errorFields } from "./error-fields";

/** What a form action shows for a failure it did not handle itself. */
export const ACTION_FAILED = "Something went wrong. Try again.";

/**
 * Next logs an uncaught error from a server action with its message, and a failed query's message holds the query's
 * parameters (a name, a date of birth, notes, answers). These wrappers catch it first: Next's own control-flow errors
 * (redirect, notFound and the like) are rethrown untouched; anything else is logged as `<label> failed` with its name
 * and code only (errorFields).
 */

const logFailure = (label: string, err: unknown) => console.error(`${label} failed`, errorFields(err));

/**
 * For an action that answers a failed step in its own words, `await step().catch(loggedNull("saveThingAction"))`: the
 * failure is logged as the wrappers below log theirs, and the result is null.
 */
export const loggedNull = (label: string) => (err: unknown): null => {
  logFailure(label, err);
  return null;
};

/**
 * For an action that returns a form state: a failure comes back as `{ status: "error", message: ACTION_FAILED }`. The
 * last parameter is only a type check: a state with no "error" status needs a third argument, which nothing can pass.
 */
export function safeAction<A extends unknown[], S extends { status: string; message?: string }>(
  label: string,
  action: (...args: A) => Promise<S>,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- a type check only, never passed.
  ..._needsErrorStatus: "error" extends S["status"] ? [] : [never]
): (...args: A) => Promise<S> {
  return async (...args) => {
    try {
      return await action(...args);
    } catch (err) {
      unstable_rethrow(err);
      logFailure(label, err);
      // S has an "error" status (checked above) and an optional message.
      return { status: "error", message: ACTION_FAILED } as S;
    }
  };
}

/** For an action with no state to show: a failure is thrown again as a plain `<label> failed`, with no details. */
export function safeVoidAction<A extends unknown[]>(label: string, action: (...args: A) => Promise<void>): (...args: A) => Promise<void> {
  return async (...args) => {
    try {
      await action(...args);
    } catch (err) {
      unstable_rethrow(err);
      logFailure(label, err);
      throw new Error(`${label} failed`);
    }
  };
}
