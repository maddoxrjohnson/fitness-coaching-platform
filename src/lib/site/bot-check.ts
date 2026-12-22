import { checkBotId } from "botid/server";
import { type SiteFailure, reportSiteFailure } from "../log/site-failure";

/**
 * Vercel BotID (Basic) on a public form's post: whether it may go on. A bot may not, nor may anyone when the check itself
 * fails (off Vercel, say), which is reported to the coach as `what`; both get the form's own "not available" message, so
 * a bot learns nothing. `name` starts the log lines. The check costs a round trip, so callers run it after everything
 * cheaper. The browser adds its headers only to the paths listed in src/instrumentation-client.ts. In `next dev` it
 * answers human.
 */
export async function passesBotCheck(name: string, what: SiteFailure): Promise<boolean> {
  try {
    if (!(await checkBotId()).isBot) return true;
    console.warn(`${name} refused: bot`);
  } catch (err) {
    console.error(`${name} bot check failed`, { error: err instanceof Error ? err.name : "unknown" });
    reportSiteFailure(what, err);
  }
  return false;
}
