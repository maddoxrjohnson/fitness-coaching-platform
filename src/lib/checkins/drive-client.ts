/**
 * The few Drive calls the check-in inbox needs, sent with an OAuth access token for the coaching account. The
 * poller (`drive-inbox.ts`) takes a `DriveClient`, so tests use an in-memory fake instead of this.
 */
import { type CallLimits, callSignal, redact } from "../sheets/google-api";

export type DriveFile = {
  id: string;
  name: string;
  mimeType: string;
  /** Bytes; null for Google-native files, which have no downloadable content. */
  size: number | null;
  /** Drive's SHA-256 of the content (hex), when it gives one. */
  sha256: string | null;
  /** Drive's MD5 (hex); used to check a download when there is no SHA-256. */
  md5: string | null;
  createdTime: Date;
  appProperties: Record<string, string>;
};

export type DriveFolderInfo = { id: string; isFolder: boolean; trashed: boolean; ownedByMe: boolean };

export type DrivePermission = { type: string; role: string; emailAddress?: string };

export interface DriveClient {
  folder(id: string): Promise<DriveFolderInfo>;
  permissions(id: string): Promise<DrivePermission[]>;
  /** One file's metadata, as `list` gives it. */
  file(id: string): Promise<DriveFile>;
  /** The folder's direct children that are not in the trash, every page. */
  list(folderId: string): Promise<DriveFile[]>;
  /** The file's bytes; throws once more than `maxBytes` arrive. */
  download(id: string, maxBytes: number): Promise<Uint8Array>;
  /** Moves the file from one folder to another and sets app properties on it, in one call. */
  move(id: string, from: string, to: string, appProperties: Record<string, string>): Promise<void>;
  /** Puts the file in Drive's trash (Drive empties the trash after 30 days). */
  trash(id: string): Promise<void>;
}

const FILES = "https://www.googleapis.com/drive/v3/files";
const FOLDER_MIME = "application/vnd.google-apps.folder";

const FILE_FIELDS = "id,name,mimeType,size,sha256Checksum,md5Checksum,createdTime,appProperties";

type RawFile = {
  id: string; name: string; mimeType: string; size?: string; sha256Checksum?: string; md5Checksum?: string; createdTime: string; appProperties?: Record<string, string>;
};

const toFile = (f: RawFile): DriveFile => ({
  id: f.id,
  name: f.name,
  mimeType: f.mimeType,
  size: f.size === undefined ? null : Number(f.size),
  sha256: f.sha256Checksum?.toLowerCase() ?? null,
  md5: f.md5Checksum?.toLowerCase() ?? null,
  createdTime: new Date(f.createdTime),
  appProperties: f.appProperties ?? {},
});

/** Drive ids are URL-safe base64-like; checking keeps an id from changing a query string or a search. */
export function checkDriveId(id: string): string {
  if (!/^[A-Za-z0-9_-]{10,200}$/.test(id)) throw new Error("That is not a Drive id.");
  return id;
}

/** The longest one metadata call (folder, list page, move, trash) may take. */
const DRIVE_CALL_MS = 60_000;
/** The longest a download may take, its body included: 1 GB, the local limit, at about 0.6 MB a second. */
const DOWNLOAD_MS = 30 * 60_000;

/**
 * With `limits.until` (a server pass's hard end), every call gets a timeout: its cap, cut to the time left. Without it
 * (the local runner), calls have no timeout.
 */
export function driveWithToken(token: string, limits: CallLimits = {}): DriveClient {
  const call = async (method: "GET" | "POST" | "PATCH", url: string, body?: unknown): Promise<unknown> => {
    const res = await fetch(url, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: callSignal(DRIVE_CALL_MS, limits.until),
    });
    if (!res.ok) throw new Error(`${method} ${redact(url.split("?")[0])} -> ${res.status} ${redact((await res.text()).slice(0, 300))}`);
    const text = await res.text();
    return text ? JSON.parse(text) : {};
  };

  return {
    async folder(id) {
      const f = (await call("GET", `${FILES}/${checkDriveId(id)}?fields=id,mimeType,trashed,ownedByMe`)) as {
        id: string; mimeType?: string; trashed?: boolean; ownedByMe?: boolean;
      };
      return { id: f.id, isFolder: f.mimeType === FOLDER_MIME, trashed: f.trashed === true, ownedByMe: f.ownedByMe === true };
    },

    async permissions(id) {
      const r = (await call("GET", `${FILES}/${checkDriveId(id)}/permissions?fields=permissions(type,role,emailAddress)`)) as {
        permissions?: DrivePermission[];
      };
      return r.permissions ?? [];
    },

    async file(id) {
      return toFile((await call("GET", `${FILES}/${checkDriveId(id)}?fields=${FILE_FIELDS}`)) as RawFile);
    },

    async list(folderId) {
      const q = `'${checkDriveId(folderId)}' in parents and trashed = false`;
      const fields = `nextPageToken,files(${FILE_FIELDS})`;
      const out: DriveFile[] = [];
      let pageToken: string | undefined;
      do {
        const params = new URLSearchParams({ q, fields, pageSize: "100", spaces: "drive", orderBy: "createdTime" });
        if (pageToken) params.set("pageToken", pageToken);
        const r = (await call("GET", `${FILES}?${params}`)) as { nextPageToken?: string; files?: RawFile[] };
        out.push(...(r.files ?? []).map(toFile));
        pageToken = r.nextPageToken;
      } while (pageToken);
      return out;
    },

    async download(id, maxBytes) {
      // The signal also ends a body that stops arriving.
      const res = await fetch(`${FILES}/${checkDriveId(id)}?alt=media`, { headers: { authorization: `Bearer ${token}` }, signal: callSignal(DOWNLOAD_MS, limits.until) });
      if (!res.ok || !res.body) throw new Error(`Download -> ${res.status} ${redact((await res.text()).slice(0, 300))}`);
      const tooLarge = () => new Error(`The file is larger than ${Math.round(maxBytes / 1024 / 1024)} MB`);
      const declared = Number(res.headers.get("content-length"));
      if (Number.isFinite(declared) && declared > maxBytes) {
        await res.body.cancel();
        throw tooLarge();
      }
      // One buffer of the declared size when there is one, so a large zip is not held twice.
      let out = Buffer.alloc(Number.isFinite(declared) && declared > 0 ? declared : 1024 * 1024);
      let total = 0;
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (total + value.byteLength > maxBytes) {
          await reader.cancel();
          throw tooLarge();
        }
        if (total + value.byteLength > out.length) {
          const grown = Buffer.alloc(Math.min(maxBytes, Math.max(out.length * 2, total + value.byteLength)));
          out.copy(grown, 0, 0, total);
          out = grown;
        }
        out.set(value, total);
        total += value.byteLength;
      }
      return out.subarray(0, total);
    },

    async move(id, from, to, appProperties) {
      const params = new URLSearchParams({ addParents: checkDriveId(to), removeParents: checkDriveId(from), fields: "id" });
      await call("PATCH", `${FILES}/${checkDriveId(id)}?${params}`, { appProperties });
    },

    async trash(id) {
      await call("PATCH", `${FILES}/${checkDriveId(id)}?fields=id`, { trashed: true });
    },
  };
}

/** Folders named exactly `name` directly in `parent` ("root" = My Drive), owned by the signed-in account. For setup only. */
export async function findFolders(token: string, name: string, parent: string): Promise<string[]> {
  const escaped = name.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  const parentId = parent === "root" ? "root" : checkDriveId(parent);
  const params = new URLSearchParams({
    q: `name = '${escaped}' and mimeType = '${FOLDER_MIME}' and '${parentId}' in parents and trashed = false and 'me' in owners`,
    fields: "files(id)",
    spaces: "drive",
  });
  const res = await fetch(`${FILES}?${params}`, { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`Folder search -> ${res.status} ${redact((await res.text()).slice(0, 300))}`);
  return (((await res.json()) as { files?: { id: string }[] }).files ?? []).map((f) => f.id);
}

/** Makes a private folder in `parent`. For setup only. */
export async function createFolder(token: string, name: string, parent: string): Promise<string> {
  const res = await fetch(`${FILES}?fields=id`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parent === "root" ? "root" : checkDriveId(parent)] }),
  });
  if (!res.ok) throw new Error(`Folder create -> ${res.status} ${redact((await res.text()).slice(0, 300))}`);
  return ((await res.json()) as { id: string }).id;
}
