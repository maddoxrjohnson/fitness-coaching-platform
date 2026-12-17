/**
 * Makes the real prepared template, once: a private copy of the working template sheet in Drive turned into a file
 * shaped like a client file (`prepareClientTemplate`: the nine client tabs, no Coaching or Food Menu tab, the managed
 * formulas written for an empty plan), then saves its id as `prepared-template-id` in the config dir, outside the
 * repo. "Make draft" copies this file for each client. It is never shared. Refuses to overwrite an existing id, and
 * refuses a template whose Coaching-reading formulas are not the ones the app knows (the copy is then deleted).
 * Credentials and ids stay in ~/.config/coach-platform/ (oauth-client.json, oauth-token.json, template-id).
 *   npx tsx scripts/make-prepared-template.ts
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { prepareClientTemplate } from "../src/lib/sheets/draft";
import { accessToken, apiWithToken, googleConfigDir } from "../src/lib/sheets/google-api";

const cfg = googleConfigDir();

async function main() {
  if (process.argv.length > 2) throw new Error("usage: make-prepared-template.ts (no arguments; the template xlsx is no longer needed)");
  const target = join(cfg, "prepared-template-id");
  if (existsSync(target)) throw new Error("prepared-template-id already exists; delete the old prepared template in Drive and that file first");

  const api = apiWithToken(await accessToken({ dir: cfg }));
  const sourceId = readFileSync(join(cfg, "template-id"), "utf8").trim();
  const folderId = ((await api("GET", `https://www.googleapis.com/drive/v3/files/${sourceId}?fields=parents`)) as { parents: string[] }).parents[0];

  const preparedId = await prepareClientTemplate(api, { sourceId, folderId, name: "PREPARED CLIENT TEMPLATE (do not share)" }, new Date());
  writeFileSync(target, `${preparedId}\n`, { mode: 0o600 });
  console.log("prepared template made and its id saved to the config dir (not shared)");
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
