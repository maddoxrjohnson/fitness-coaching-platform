import { beforeEach, describe, expect, it, vi } from "vitest";

// The @vercel/blob calls are faked here; its error classes are the real ones.
vi.mock("@vercel/blob", async (importOriginal) => {
  const real = await importOriginal<typeof import("@vercel/blob")>();
  return { ...real, put: vi.fn(), get: vi.fn(), head: vi.fn(), del: vi.fn(), list: vi.fn() };
});

const blob = await import("@vercel/blob");
const { vercelBlobClient } = await import("./blob-store");

const KEY = `photos/ab/${"ab".padEnd(64, "0")}.jpg`;
const AT = new Date("2026-11-20T12:00:00Z");
const meta = { url: "u", downloadUrl: "d", pathname: KEY, contentDisposition: "", cacheControl: "", uploadedAt: AT, etag: '"e1"' };
const stream = (s: string) => new Blob([s]).stream();

describe("vercelBlobClient", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("writes private objects under the exact key, overwriting, with the content type", async () => {
    const c = await vercelBlobClient();
    await c.put(KEY, Buffer.from("x"), "image/png");
    expect(blob.put).toHaveBeenCalledWith(KEY, Buffer.from("x"), expect.objectContaining({ access: "private", addRandomSuffix: false, allowOverwrite: true, contentType: "image/png" }));
  });

  it("reads current bytes past the cache, streams through it, and maps a missing object to null", async () => {
    const c = await vercelBlobClient();
    vi.mocked(blob.get).mockResolvedValueOnce({ statusCode: 200, stream: stream("hello"), headers: new Headers() as never, blob: { ...meta, contentType: "image/jpeg", size: 5 } });
    expect(await c.get(KEY)).toEqual({ bytes: Buffer.from("hello"), uploadedAt: AT });
    expect(blob.get).toHaveBeenLastCalledWith(KEY, { access: "private", useCache: false });

    vi.mocked(blob.get).mockResolvedValueOnce({ statusCode: 200, stream: stream("hi"), headers: new Headers() as never, blob: { ...meta, contentType: "image/jpeg", size: 2 } });
    expect(await new Response(await c.stream(KEY)).text()).toBe("hi");
    expect(blob.get).toHaveBeenLastCalledWith(KEY, { access: "private" });

    vi.mocked(blob.get).mockResolvedValue(null);
    expect(await c.get(KEY)).toBeNull();
    expect(await c.stream(KEY)).toBeNull();
  });

  it("throws on an answer other than 200", async () => {
    const c = await vercelBlobClient();
    vi.mocked(blob.get).mockResolvedValue({ statusCode: 304, stream: null, headers: new Headers() as never, blob: { ...meta, contentType: null, size: null } });
    await expect(c.get(KEY)).rejects.toThrow(/304/);
    await expect(c.stream(KEY)).rejects.toThrow(/304/);
  });

  it("heads an object with its ETag, null when missing, and passes other errors on", async () => {
    const c = await vercelBlobClient();
    vi.mocked(blob.head).mockResolvedValueOnce({ ...meta, size: 1, contentType: "image/jpeg" });
    expect(await c.head(KEY)).toEqual({ pathname: KEY, uploadedAt: AT, etag: '"e1"' });
    vi.mocked(blob.head).mockRejectedValueOnce(new blob.BlobNotFoundError());
    expect(await c.head(KEY)).toBeNull();
    vi.mocked(blob.head).mockRejectedValueOnce(new blob.BlobServiceNotAvailable());
    await expect(c.head(KEY)).rejects.toBeInstanceOf(blob.BlobServiceNotAvailable);
  });

  it("deletes one object only if its ETag still matches", async () => {
    const c = await vercelBlobClient();
    expect(await c.del(KEY, '"e1"')).toBe(true);
    expect(blob.del).toHaveBeenLastCalledWith(KEY, { ifMatch: '"e1"' });
    vi.mocked(blob.del).mockRejectedValueOnce(new blob.BlobPreconditionFailedError());
    expect(await c.del(KEY, '"e1"')).toBe(false);
    vi.mocked(blob.del).mockRejectedValueOnce(new blob.BlobNotFoundError());
    expect(await c.del(KEY, '"e1"')).toBe(true);
    vi.mocked(blob.del).mockRejectedValueOnce(new blob.BlobServiceNotAvailable());
    await expect(c.del(KEY, '"e1"')).rejects.toBeInstanceOf(blob.BlobServiceNotAvailable);
    expect(blob.head).not.toHaveBeenCalled(); // other error classes were already retried by the SDK: no second look
  });

  it("counts a missing key as gone even when the conditional delete fails with a plain BlobError", async () => {
    const c = await vercelBlobClient();
    // Real Blob: del with ifMatch on a missing key throws BlobError("The specified key does not exist."), not BlobNotFoundError.
    vi.mocked(blob.del).mockRejectedValueOnce(new blob.BlobError("The specified key does not exist."));
    vi.mocked(blob.head).mockRejectedValueOnce(new blob.BlobNotFoundError());
    expect(await c.del(KEY, '"e1"')).toBe(true);
    // The same error with the object still there is a real failure, and so is a head that fails too.
    const real = new blob.BlobError("boom");
    vi.mocked(blob.del).mockRejectedValueOnce(real);
    vi.mocked(blob.head).mockResolvedValueOnce({ ...meta, size: 1, contentType: "image/jpeg" });
    await expect(c.del(KEY, '"e1"')).rejects.toBe(real);
    vi.mocked(blob.del).mockRejectedValueOnce(real);
    vi.mocked(blob.head).mockRejectedValueOnce(new blob.BlobServiceNotAvailable());
    await expect(c.del(KEY, '"e1"')).rejects.toBe(real);
  });

  it("lists across pages by following the cursor", async () => {
    const c = await vercelBlobClient();
    const item = (pathname: string) => ({ url: "u", downloadUrl: "d", pathname, size: 1, uploadedAt: AT, etag: "e" });
    vi.mocked(blob.list)
      .mockResolvedValueOnce({ blobs: [item("photos/a")], cursor: "next", hasMore: true })
      .mockResolvedValueOnce({ blobs: [item("photos/b")], hasMore: false });
    const seen = [];
    for await (const o of c.list("photos/")) seen.push(o);
    expect(seen).toEqual([
      { pathname: "photos/a", uploadedAt: AT },
      { pathname: "photos/b", uploadedAt: AT },
    ]);
    expect(vi.mocked(blob.list).mock.calls.map(([o]) => [o?.prefix, o?.cursor])).toEqual([
      ["photos/", undefined],
      ["photos/", "next"],
    ]);
  });
});
