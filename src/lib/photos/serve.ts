import { eq } from "drizzle-orm";
import { checkinMessages, photos } from "../../db/schema";
import type { Db } from "../../db/types";
import type { Access } from "../auth/access";
import type { PhotoStore } from "./store";

const SHA256 = /^[0-9a-f]{64}$/;

export type PhotoSize = "view" | "full";

export type ServePhotoDeps = {
  access: () => Promise<Access>;
  db: () => Promise<Db>;
  store: () => Promise<Pick<PhotoStore, "readStream">>;
};

export const photoUrl = (sha256: string, size: PhotoSize) => `/app/photos/${sha256}?size=${size}`;

const answer = (status: number) => new Response(null, { status });

/**
 * Answers a request for a check-in photo. These are body photos behind sign-in, so the access check is made here as
 * well as in the proxy, nothing is cached, and only a photo a check-in message refers to is served. Failures say
 * nothing, and the log gets only the kind of error: database and file errors quote the hash, so their text stays out.
 * The photo is streamed, not buffered: a Vercel function's buffered response is capped at 4.5 MB.
 */
export async function servePhoto(sha256: string, size: string | null, deps: ServePhotoDeps): Promise<Response> {
  if (!SHA256.test(sha256)) return answer(404);
  if (size !== null && size !== "view" && size !== "full") return answer(404);
  const access = await deps.access();
  if (access === "needs-sign-in") return answer(401);
  if (access !== "open" && access !== "signed-in") return answer(404);

  try {
    const db = await deps.db();
    const [photo] = await db
      .select({ ext: photos.ext })
      .from(photos)
      .innerJoin(checkinMessages, eq(checkinMessages.photoSha256, photos.sha256))
      .where(eq(photos.sha256, sha256))
      .limit(1);
    if (!photo) return answer(404);
    const wanted = size ?? "view";
    const body = await (await deps.store()).readStream({ sha256, ext: photo.ext }, wanted);
    return new Response(body, {
      headers: {
        "Content-Type": wanted === "full" && photo.ext === "png" ? "image/png" : "image/jpeg",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
      },
    });
  } catch (err) {
    // A wrong PHOTO_DIR or Blob setup would otherwise break every image with no trace. Only the error's code or class
    // name: never its message, which can quote the hash or path.
    const code = (err as NodeJS.ErrnoException)?.code;
    const kind = typeof code === "string" ? code : (err as object)?.constructor?.name || (err as Error)?.name;
    console.error(`Photo route could not read a photo: ${kind || "unknown"}`);
    return answer(404);
  }
}
