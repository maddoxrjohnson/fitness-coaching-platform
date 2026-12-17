/** Test-only in-memory Blob store for the Blob photo store and copy script tests. Not used by the app. */
import type { BlobClient } from "./blob-store";
import { sha } from "./store";

/**
 * An in-memory Blob store for tests. `clock` sets the upload time of the next writes, and every write moves it past the
 * object's last one. An object's ETag follows its bytes only, so rewriting it with the same bytes leaves it unchanged,
 * as on Blob (checked on a real store). `hooks` run code at a chosen moment, to play another request: `afterHead` runs
 * after a `head` has answered, `beforeHead` before one looks, `beforeDel` before a `del` looks at the object.
 */
export function memoryBlobClient(clock: () => Date = () => new Date()) {
  const objects = new Map<string, { bytes: Buffer; uploadedAt: Date }>();
  type Hook = (pathname: string) => void | Promise<void>;
  const hooks: { beforeHead?: Hook; afterHead?: Hook; beforeDel?: Hook } = {};
  const etag = (o: { bytes: Buffer }) => sha(o.bytes);
  const client: BlobClient = {
    async put(pathname, bytes) {
      const last = objects.get(pathname)?.uploadedAt.getTime() ?? -Infinity;
      objects.set(pathname, { bytes: Buffer.from(bytes), uploadedAt: new Date(Math.max(clock().getTime(), last + 1)) });
    },
    async get(pathname) {
      const o = objects.get(pathname);
      return o ? { bytes: Buffer.from(o.bytes), uploadedAt: o.uploadedAt } : null;
    },
    async stream(pathname) {
      const o = objects.get(pathname);
      return o ? new Blob([new Uint8Array(o.bytes)]).stream() : null;
    },
    async head(pathname) {
      await hooks.beforeHead?.(pathname);
      const o = objects.get(pathname);
      const answer = o ? { pathname, uploadedAt: o.uploadedAt, etag: etag(o) } : null;
      await hooks.afterHead?.(pathname);
      return answer;
    },
    async del(pathname, ifMatch) {
      await hooks.beforeDel?.(pathname);
      const o = objects.get(pathname);
      if (!o) return true; // already gone
      if (etag(o) !== ifMatch) return false;
      objects.delete(pathname);
      return true;
    },
    async *list(prefix) {
      for (const [pathname, o] of [...objects].sort(([a], [b]) => a.localeCompare(b))) {
        if (pathname.startsWith(prefix)) yield { pathname, uploadedAt: o.uploadedAt };
      }
    },
  };
  return { client, objects, hooks };
}
