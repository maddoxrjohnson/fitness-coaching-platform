import { PhotoError, type PhotoStore } from "./store";

/**
 * Picks and opens the photo store for this copy of the app. Kept apart from ./store.ts because it loads the disk and
 * Blob stores, which are built on ./store.ts; holding it there would make each store import the module that loads it.
 */

/**
 * Which store `openPhotoStore` opens: Blob on the coach-only copy (always; the server has no photo folder) or when
 * PHOTO_STORE=blob (local scripts that work on the server's photos), the disk otherwise. Blob needs credentials:
 * BLOB_READ_WRITE_TOKEN, or BLOB_STORE_ID with Vercel OIDC (a deployed function gets the OIDC token with each request).
 */
export function photoStoreKind(env: Record<string, string | undefined> = process.env): "disk" | "blob" {
  const wanted = env.PHOTO_STORE ?? "";
  if (wanted !== "" && wanted !== "disk" && wanted !== "blob") throw new PhotoError('PHOTO_STORE must be "blob", "disk" or unset.');
  if (env.COACH_ONLY !== "1" && wanted !== "blob") return "disk";
  if (!env.BLOB_READ_WRITE_TOKEN && !env.BLOB_STORE_ID) {
    throw new PhotoError("The photo store is Vercel Blob here, but no Blob credentials are set (BLOB_READ_WRITE_TOKEN or BLOB_STORE_ID).");
  }
  return "blob";
}

/** Opens the photo store for this copy of the app (see `photoStoreKind`). Never falls back to the disk on the server. */
export async function openPhotoStore(): Promise<PhotoStore> {
  if (photoStoreKind() === "blob") {
    const { blobPhotoStore, vercelBlobClient } = await import("./blob-store");
    return blobPhotoStore(await vercelBlobClient());
  }
  const { openDiskPhotoStore } = await import("./disk-store");
  return openDiskPhotoStore();
}
