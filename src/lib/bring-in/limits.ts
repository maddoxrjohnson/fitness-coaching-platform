/**
 * The Bring in sheet page's time limit, in seconds: its `maxDuration` (src/app/app/clients/[id]/bring-in/page.tsx, which
 * must give the number itself, since Next reads segment config without running the module) and so its server actions'.
 */
export const BRING_IN_MAX_DURATION_S = 800;

/** How long before that limit no Google call may still run, so a slow call fails with a message instead of the function being cut off. */
export const BRING_IN_MARGIN_S = 60;

/** The time no Google call of a press that starts at `now` may run past. */
export const bringInDeadline = (now: number = Date.now()) => new Date(now + (BRING_IN_MAX_DURATION_S - BRING_IN_MARGIN_S) * 1000);
