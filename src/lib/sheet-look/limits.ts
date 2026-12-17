/**
 * The Plan sheet look page's time limit, in seconds: its `maxDuration` (src/app/app/settings/sheet-look/page.tsx, which
 * must give the number itself, since Next reads segment config without running the module) and so its server actions'.
 */
export const SHEET_LOOK_MAX_DURATION_S = 800;

/** How long before that limit no Google call may still run, so a slow call fails with a message instead of the function being cut off. */
export const SHEET_LOOK_MARGIN_S = 60;

/** The time no Google call of a press that starts at `now` may run past. */
export const sheetLookDeadline = (now: number = Date.now()) => new Date(now + (SHEET_LOOK_MAX_DURATION_S - SHEET_LOOK_MARGIN_S) * 1000);
