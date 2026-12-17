import { parsePhotoFileName, photoFileNames, preparePhoto, sha, type PhotoExt, type PhotoStore } from "./store";

/**
 * The photo store in a private Vercel Blob store (the hosted coach app, or a local server with PHOTO_STORE=blob): the
 * layout in ./store.ts under PREFIX, written with the same preparation as the disk store. Objects are private: they are
 * read back here with the store's credentials and served by the photo route, never by a Blob URL. Blob has no way to
 * touch an object, so a kept file is uploaded again, which gives it a fresh upload time as the disk store's fresh
 * modified time does. Errors name only the kind of failure; the keys are hashes, never a client's data.
 */

export const PREFIX = "photos/";

/** One object as the store sees it. */
export type BlobObject = { pathname: string; uploadedAt: Date };
/** What `head` says about an object: also its ETag, for a conditional delete. */
export type BlobHead = BlobObject & { etag: string };

/** The few Blob calls the store makes, so tests can use an in-memory fake (./blob-test-helpers.ts). */
export type BlobClient = {
  /** Writes (or overwrites) a private object. */
  put(pathname: string, bytes: Buffer, contentType: string): Promise<void>;
  /** The object's current bytes (never a cached copy), or null when there is none. */
  get(pathname: string): Promise<{ bytes: Buffer; uploadedAt: Date } | null>;
  /** The object's bytes as a stream, possibly from Blob's cache (see `readStream`), or null when there is none. */
  stream(pathname: string): Promise<ReadableStream<Uint8Array> | null>;
  head(pathname: string): Promise<BlobHead | null>;
  /** Deletes the object if it still has this ETag; false (nothing deleted) when it has changed since. Gone is fine. */
  del(pathname: string, ifMatch: string): Promise<boolean>;
  list(prefix: string): AsyncIterable<BlobObject>;
};

/** The two objects of a photo. Refuses anything but a hash and a known type, like the disk store. */
export function blobPaths(sha256: string, ext: PhotoExt) {
  const n = photoFileNames(sha256, ext);
  return { full: `${PREFIX}${n.sub}/${n.full}`, view: `${PREFIX}${n.sub}/${n.view}` };
}

export const blobContentType = (pathname: string) => (pathname.endsWith(".png") ? "image/png" : "image/jpeg");

/** An error the photo route logs as it does a missing file on disk (only its code, ENOENT). */
const missing = () => Object.assign(new Error("photo object is missing"), { code: "ENOENT" });

export function blobPhotoStore(client: BlobClient): PhotoStore {
  return {
    async put(input) {
      const { full, view, photo } = await preparePhoto(input);
      const p = blobPaths(photo.sha256, photo.ext);
      // As on disk, an object counts as kept only when it holds exactly the bytes we would write now. Either way it is
      // uploaded: a kept one needs a fresh upload time, which protects it from "Delete this person" and the sweep while
      // an import that uses it has not committed its row.
      const write = async (pathname: string, bytes: Buffer) => {
        const kept = (await client.get(pathname))?.bytes.equals(bytes) ?? false;
        await client.put(pathname, bytes, blobContentType(pathname));
        return kept;
      };
      const fullOk = await write(p.full, full);
      const viewOk = await write(p.view, view);
      return { ...photo, alreadyStored: fullOk && viewOk };
    },

    async verify(ref) {
      let p: ReturnType<typeof blobPaths>;
      try {
        p = blobPaths(ref.sha256, ref.ext);
      } catch (e) {
        return { ok: false, problem: (e as Error).message };
      }
      for (const [pathname, want, label] of [
        [p.full, ref.fileSha256, "full photo"],
        [p.view, ref.viewSha256, "viewer copy"],
      ] as const) {
        const got = await client.get(pathname);
        if (!got) return { ok: false, problem: `${label} is missing` };
        if (sha(got.bytes) !== want) return { ok: false, problem: `${label} does not match its recorded hash` };
      }
      return { ok: true };
    },

    async read(ref, size) {
      const p = blobPaths(ref.sha256, ref.ext);
      const got = await client.get(size === "full" ? p.full : p.view);
      if (!got) throw missing();
      return got.bytes;
    },

    async readStream(ref, size) {
      const p = blobPaths(ref.sha256, ref.ext);
      // Blob's cache may serve a copy up to a minute old (cacheControlMaxAge). That is harmless here: each key belongs
      // to one photo, the route checks the photo's row first, and the bytes under a key only change when a re-import
      // rewrites them with what is the same photo. Verifying and `put` always read the current bytes instead.
      const stream = await client.stream(size === "full" ? p.full : p.view);
      if (!stream) throw missing();
      return stream;
    },

    async remove(ref, opts = {}) {
      const p = blobPaths(ref.sha256, ref.ext);
      const found: BlobHead[] = [];
      for (const pathname of [p.full, p.view]) {
        const h = await client.head(pathname);
        if (h) found.push(h);
      }
      const minAge = opts.minAgeMs;
      const now = (opts.now ?? new Date()).getTime();
      if (minAge !== undefined && found.some((h) => now - h.uploadedAt.getTime() < minAge)) return false;
      for (const h of found) {
        if (minAge !== undefined) {
          // Blob's ETag comes from the content (checked on the dev store), so uploading the same bytes again
          // (an import keeping the photo) leaves it unchanged and the conditional delete below cannot see that. Only the
          // upload time moves, so look once more right before each delete. What is left is the gap between this look and
          // the delete: milliseconds normally, but the SDK retries a failing delete (backoff of seconds), and a retry
          // after a lost answer is a second delete whose ETag still matches. So it takes a degraded Blob plus an import
          // of the same orphaned photo in that window. Rare, and accepted, as the disk store's stat then unlink is.
          const again = await client.head(h.pathname);
          if (!again) continue; // someone else removed it
          if (again.uploadedAt.getTime() !== h.uploadedAt.getTime()) return false; // uploaded again since (also never "younger")
        }
        // Still passes the ETag seen above: harmless, and it stops a delete of bytes that did change.
        if (!(await client.del(h.pathname, h.etag))) return false;
      }
      return true;
    },

    async *list() {
      for await (const o of client.list(PREFIX)) {
        const [sub, name, ...more] = o.pathname.slice(PREFIX.length).split("/");
        const file = name !== undefined && more.length === 0 ? parsePhotoFileName(sub, name) : null;
        if (file) yield { ...file, changedAt: o.uploadedAt };
      }
    },
  };
}

/**
 * The real client over @vercel/blob. It finds credentials itself: Vercel OIDC with BLOB_STORE_ID (a deployed function
 * gets the token with each request; locally, VERCEL_OIDC_TOKEN comes from `vercel env pull`), else
 * BLOB_READ_WRITE_TOKEN.
 * `get` skips Blob's cache, so a check right after an overwrite sees the new bytes; `stream` (the photo route) uses it.
 */
export async function vercelBlobClient(): Promise<BlobClient> {
  const blob = await import("@vercel/blob");
  return {
    async put(pathname, bytes, type) {
      await blob.put(pathname, bytes, { access: "private", addRandomSuffix: false, allowOverwrite: true, contentType: type, cacheControlMaxAge: 60 });
    },
    async get(pathname) {
      const got = await blob.get(pathname, { access: "private", useCache: false });
      if (!got) return null;
      if (got.statusCode !== 200) throw new Error(`unexpected Blob answer ${got.statusCode}`);
      return { bytes: Buffer.from(await new Response(got.stream).arrayBuffer()), uploadedAt: got.blob.uploadedAt };
    },
    async stream(pathname) {
      const got = await blob.get(pathname, { access: "private" });
      if (!got) return null;
      if (got.statusCode !== 200) throw new Error(`unexpected Blob answer ${got.statusCode}`);
      return got.stream;
    },
    async head(pathname) {
      try {
        const h = await blob.head(pathname);
        return { pathname: h.pathname, uploadedAt: h.uploadedAt, etag: h.etag };
      } catch (e) {
        if (e instanceof blob.BlobNotFoundError) return null;
        throw e;
      }
    },
    async del(pathname, ifMatch) {
      try {
        await blob.del(pathname, { ifMatch });
        return true;
      } catch (e) {
        if (e instanceof blob.BlobPreconditionFailedError) return false;
        if (e instanceof blob.BlobNotFoundError) return true;
        // A delete with ifMatch on a missing key fails with a plain BlobError, not BlobNotFoundError (checked 24 Nov
        // 2026), so for that class only (not the others, which the SDK has already retried) ask whether the object is
        // there. Gone is fine.
        if (e instanceof Error && e.constructor === blob.BlobError) {
          try {
            await blob.head(pathname);
          } catch (headError) {
            if (headError instanceof blob.BlobNotFoundError) return true;
          }
        }
        throw e;
      }
    },
    async *list(prefix) {
      let cursor: string | undefined;
      do {
        const page = await blob.list({ prefix, cursor, limit: 1000 });
        for (const b of page.blobs) yield { pathname: b.pathname, uploadedAt: b.uploadedAt };
        cursor = page.hasMore ? page.cursor : undefined;
      } while (cursor);
    },
  };
}
