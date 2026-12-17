/**
 * Sets up the Drive folders the check-in importer uses, once: "Check-in inbox" in the coaching account's My Drive,
 * with "Done" inside it. An existing folder with the exact name (owned by the account, not in the trash) is used;
 * a missing one is made, private, only with --create. Saves the two ids as checkin-inbox-folder-id and
 * checkin-done-folder-id in the Google config directory (outside the repo, mode 600). Refuses when a name matches
 * several folders, and never replaces a saved id (delete the id file first to change it). Never shares anything.
 *   npm run checkins:inbox-setup               (finds the folders; says what is missing)
 *   npm run checkins:inbox-setup -- --create   (also makes missing ones)
 * Then, on the iPhone: the client's chat > Export chat > Include media > Google Drive > Check-in inbox.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createFolder, findFolders } from "../src/lib/checkins/drive-client";
import { inboxFolderFiles } from "../src/lib/checkins/drive-inbox";
import { accessToken, googleConfigDir } from "../src/lib/sheets/google-api";

const INBOX_NAME = "Check-in inbox";
const DONE_NAME = "Done";

async function main() {
  const argv = process.argv.slice(2);
  if (argv.some((a) => a !== "--create")) throw new Error("usage: set-up-checkin-inbox.ts [--create]");
  const create = argv.includes("--create");
  const dir = googleConfigDir();
  const saved = (file: string) => (existsSync(join(dir, file)) ? readFileSync(join(dir, file), "utf8").trim() : "");
  const token = await accessToken({ dir });

  const resolve = async (label: string, name: string, parent: string, file: string): Promise<string | null> => {
    const found = await findFolders(token, name, parent);
    const current = saved(file);
    if (found.length > 1) throw new Error(`${found.length} folders are named "${label}"; rename or remove the extras, then run this again`);
    if (current) {
      if (found.length === 1 && found[0] === current) {
        console.log(`${label}: already set up`);
        return current;
      }
      throw new Error(`${file} is already saved but does not match the "${label}" folder in Drive; delete ${file} to set it up again`);
    }
    let id = found[0];
    if (!id) {
      if (!create) {
        console.log(`${label}: not found; run again with --create to make it`);
        return null;
      }
      id = await createFolder(token, name, parent);
      console.log(`${label}: made`);
    } else {
      console.log(`${label}: found`);
    }
    writeFileSync(join(dir, file), `${id}\n`, { mode: 0o600 });
    return id;
  };

  const inbox = await resolve(INBOX_NAME, INBOX_NAME, "root", inboxFolderFiles.inbox);
  if (!inbox) return;
  const done = await resolve(`${INBOX_NAME}/${DONE_NAME}`, DONE_NAME, inbox, inboxFolderFiles.done);
  if (done) console.log("Ready. Start the importer with: npm run checkins:inbox");
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
