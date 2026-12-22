import { randomBytes } from "node:crypto";
import { constants as fsc, existsSync, readFileSync, type Stats } from "node:fs";
import { mkdir, open, readdir, readFile, realpath, rename, rm, stat, utimes } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { parsePhotoFileName, PhotoError, photoFileNames, preparePhoto, verifyPhoto, type PhotoExt, type PhotoStore } from "./store";

/**
 * The photo store on the local disk (a local app and scripts, and the tests): the layout in ./store.ts under one
 * private folder. Folders are mode 700 and files mode 600. Writes go to a temp file, are flushed, then renamed, so a
 * crash never leaves a half-written photo under its real name.
 */

const DEFAULT_PHOTO_DIR = path.join(homedir(), ".local", "share", "coach-platform", "photos");

/** The disk store also says where its folder is (tests and scripts that look at the files). */
export type DiskPhotoStore = PhotoStore & { root: string };

async function writeAtomic(dir: string, name: string, bytes: Buffer) {
  const final = path.join(dir, name);
  const tmp = path.join(dir, `.${name}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    const fh = await open(tmp, fsc.O_WRONLY | fsc.O_CREAT | fsc.O_EXCL, 0o600);
    try {
      await fh.writeFile(bytes);
      await fh.sync();
    } finally {
      await fh.close();
    }
    await rename(tmp, final);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
  await syncDir(dir);
}

async function syncDir(dir: string) {
  const d = await open(dir, "r");
  try {
    await d.sync();
  } finally {
    await d.close();
  }
}

const SUB = /^[0-9a-f]{2}$/;

async function listDir(dir: string): Promise<string[]> {
  try {
    return await readdir(/* turbopackIgnore: true */ dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}

async function readIfPresent(file: string): Promise<Buffer | null> {
  try {
    return await readFile(file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

async function statIfPresent(file: string): Promise<Stats | null> {
  try {
    return await stat(file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

/** True when `child` is `parent` or inside it. */
const isInside = (parent: string, child: string) => {
  const rel = path.relative(parent, child);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};

const isRepoRoot = (d: string) => {
  try {
    return JSON.parse(readFileSync(path.join(/* turbopackIgnore: true */ d, "package.json"), "utf8")).name === "coach-platform";
  } catch {
    return false;
  }
};

/** The repo root: the folder above this module whose package.json is this project's (not cwd, not .next). */
function findRepoDir(): string {
  let d = path.dirname(fileURLToPath(import.meta.url));
  for (;;) {
    if (isRepoRoot(d)) return d;
    const up = path.dirname(d);
    if (up === d) throw new PhotoError("Could not find the repo folder to keep photos out of it.");
    d = up;
  }
}

/** Real path of `p`, following symlinks in the part of it that already exists. */
async function resolveExisting(p: string): Promise<string> {
  const abs = path.resolve(p);
  let head = abs;
  while (!existsSync(head)) {
    const up = path.dirname(head);
    if (up === head) break;
    head = up;
  }
  return path.join(await realpath(head), path.relative(head, abs));
}

/**
 * Opens (creating if needed) the photo folder. Refuses a relative path, a folder inside the repo
 * (found from this module's location; `repoDir` is a test override), and a folder that others can read (fix with
 * `chmod 700`; folders on a Windows drive under /mnt cannot be private, so keep photos on a local Linux disk).
 */
export async function openDiskPhotoStore(
  dir: string = process.env.PHOTO_DIR || DEFAULT_PHOTO_DIR,
  { repoDir }: { repoDir?: string } = {},
): Promise<DiskPhotoStore> {
  if (!path.isAbsolute(dir)) throw new PhotoError("The photo folder must be an absolute path.");
  const repo = await realpath(/* turbopackIgnore: true */ repoDir ?? findRepoDir());
  const inRepo = new PhotoError("The photo folder must not be inside the repo.");
  if (isInside(repo, await resolveExisting(dir))) throw inRepo; // before creating anything
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const root = await realpath(/* turbopackIgnore: true */ dir);
  if (isInside(repo, root)) throw inRepo; // through a symlink
  const st = await stat(root);
  if (!st.isDirectory()) throw new PhotoError("The photo folder is not a folder.");
  if ((st.mode & 0o077) !== 0) {
    throw new PhotoError(`The photo folder can be read by others; run chmod 700 on it (now ${(st.mode & 0o777).toString(8)}).`);
  }

  const paths = (sha256: string, ext: PhotoExt) => {
    const names = photoFileNames(sha256, ext);
    return { sub: path.join(root, names.sub), fullName: names.full, viewName: names.view };
  };
  const fileOf = (ref: { sha256: string; ext: PhotoExt }, size: "full" | "view") => {
    const p = paths(ref.sha256, ref.ext);
    return path.join(p.sub, size === "full" ? p.fullName : p.viewName);
  };

  return {
    root,

    async put(input) {
      const { full, view, photo } = await preparePhoto(input);
      const { sub, fullName, viewName } = paths(photo.sha256, photo.ext);
      if (!existsSync(sub)) {
        await mkdir(sub, { recursive: true, mode: 0o700 });
        await syncDir(root);
      }
      // Preparing is deterministic, so a stored file is kept only if it is exactly what we would
      // write now. Anything else (missing, damaged, bit rot, an older sharp's output) is rewritten.
      // A kept file gets a fresh modified time, as a written one does: the leftover-file sweep and "Delete this person"
      // leave recently changed files alone, which is what protects a photo an import is using before its row commits.
      const keep = async (name: string, bytes: Buffer) => {
        const file = path.join(sub, name);
        if (!((await readIfPresent(file))?.equals(bytes) ?? false)) return false;
        const t = new Date();
        await utimes(file, t, t);
        return true;
      };
      const fullOk = await keep(fullName, full);
      if (!fullOk) await writeAtomic(sub, fullName, full);
      const viewOk = await keep(viewName, view);
      if (!viewOk) await writeAtomic(sub, viewName, view);
      return { ...photo, alreadyStored: fullOk && viewOk };
    },

    verify: (ref) => verifyPhoto(ref, (size) => readIfPresent(fileOf(ref, size))),

    async read(ref, size) {
      return readFile(fileOf(ref, size));
    },

    async readStream(ref, size) {
      // Opened first, so a missing file throws ENOENT here rather than in the middle of a response.
      const fh = await open(fileOf(ref, size), "r");
      return Readable.toWeb(fh.createReadStream()) as ReadableStream<Uint8Array>;
    },

    async remove(ref, opts = {}) {
      const files = [fileOf(ref, "full"), fileOf(ref, "view")];
      if (opts.minAgeMs !== undefined) {
        const now = (opts.now ?? new Date()).getTime();
        for (const file of files) {
          const st = await statIfPresent(file);
          if (st && now - st.mtimeMs < opts.minAgeMs) return false;
        }
      }
      for (const file of files) await rm(file, { force: true });
      return true;
    },

    async *list() {
      for (const sub of (await listDir(root)).filter((d) => SUB.test(d))) {
        for (const name of await listDir(path.join(root, sub))) {
          const file = parsePhotoFileName(sub, name);
          if (!file) continue;
          const st = await statIfPresent(path.join(root, sub, name)); // null: removed since it was listed
          if (st) yield { ...file, changedAt: st.mtime };
        }
      }
    },
  };
}
