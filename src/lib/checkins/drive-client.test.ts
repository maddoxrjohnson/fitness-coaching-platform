import { afterEach, describe, expect, it, vi } from "vitest";
import { checkDriveId, driveWithToken } from "./drive-client";

const ID = "fileid000000000000000000000000001";
const FOLDER = "folderid0000000000000000000000001";

type Call = { url: URL; method: string; headers: Record<string, string>; body?: unknown };

/** Stubs fetch with `responses` in order and records each call. */
function stubFetch(responses: (() => Response)[]) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    calls.push({
      url: new URL(url),
      method: init.method ?? "GET",
      headers: (init.headers ?? {}) as Record<string, string>,
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
    });
    const next = responses.shift();
    if (!next) throw new Error("unexpected fetch");
    return next();
  });
  return calls;
}
const json = (v: unknown, status = 200) => () => new Response(JSON.stringify(v), { status });

/** A streamed body of `chunks`, with or without a Content-Length header. */
function streamed(chunks: number[], length?: number): () => Response {
  return () =>
    new Response(
      new ReadableStream({
        start(c) {
          chunks.forEach((n, i) => c.enqueue(new Uint8Array(n).fill(i + 1)));
          c.close();
        },
      }),
      { headers: length === undefined ? {} : { "content-length": String(length) } },
    );
}

afterEach(() => vi.unstubAllGlobals());

describe("driveWithToken", () => {
  it("lists every page of a folder's children, with the token and a checked query", async () => {
    const raw = (id: string) => ({ id, name: `${id}.zip`, mimeType: "application/zip", size: "12", sha256Checksum: "AB", md5Checksum: "CD", createdTime: "2026-11-03T13:00:00Z" });
    const calls = stubFetch([json({ files: [raw("a")], nextPageToken: "page2" }), json({ files: [raw("b")] })]);
    const files = await driveWithToken("tok").list(FOLDER);
    expect(files.map((f) => f.id)).toEqual(["a", "b"]);
    expect(files[0]).toMatchObject({ size: 12, sha256: "ab", md5: "cd", appProperties: {}, createdTime: new Date("2026-11-03T13:00:00Z") });
    expect(calls[0].headers.authorization).toBe("Bearer tok");
    expect(calls[0].url.searchParams.get("q")).toBe(`'${FOLDER}' in parents and trashed = false`);
    expect(calls[0].url.searchParams.get("pageToken")).toBeNull();
    expect(calls[1].url.searchParams.get("pageToken")).toBe("page2");
  });

  it("reads one file's metadata with the checksums", async () => {
    const calls = stubFetch([json({ id: ID, name: "a.zip", mimeType: "application/zip", md5Checksum: "EF", createdTime: "2026-11-03T13:00:00Z", appProperties: { k: "v" } })]);
    expect(await driveWithToken("tok").file(ID)).toEqual({
      id: ID, name: "a.zip", mimeType: "application/zip", size: null, sha256: null, md5: "ef", createdTime: new Date("2026-11-03T13:00:00Z"), appProperties: { k: "v" },
    });
    expect(calls[0].url.pathname).toBe(`/drive/v3/files/${ID}`);
    expect(calls[0].url.searchParams.get("fields")).toMatch(/sha256Checksum,md5Checksum/);
  });

  it("moves with addParents/removeParents and the stamp in the body, and trashes with trashed: true", async () => {
    const calls = stubFetch([json({ id: ID }), json({ id: ID })]);
    const d = driveWithToken("tok");
    await d.move(ID, FOLDER, "folderid0000000000000000000000002", { stamp: "x" });
    await d.trash(ID);
    expect(calls[0]).toMatchObject({ method: "PATCH", body: { appProperties: { stamp: "x" } } });
    expect(calls[0].url.pathname).toBe(`/drive/v3/files/${ID}`);
    expect(calls[0].url.searchParams.get("addParents")).toBe("folderid0000000000000000000000002");
    expect(calls[0].url.searchParams.get("removeParents")).toBe(FOLDER);
    expect(calls[1]).toMatchObject({ method: "PATCH", body: { trashed: true } });
  });

  it("downloads with alt=media, with or without a length, and stops past the cap", async () => {
    const d = driveWithToken("tok");
    const calls = stubFetch([streamed([3, 4], 7), streamed([600_000, 600_000, 10]), streamed([5, 5]), streamed([1], 999)]);
    const a = await d.download(ID, 100);
    expect(calls[0].url.searchParams.get("alt")).toBe("media");
    expect([...a]).toEqual([1, 1, 1, 2, 2, 2, 2]);
    // No length: the buffer grows past its first 1 MB.
    const b = await d.download(ID, 2_000_000);
    expect(b.byteLength).toBe(1_200_010);
    expect(b[0]).toBe(1);
    expect(b[1_199_999]).toBe(2);
    expect(b[1_200_009]).toBe(3);
    await expect(d.download(ID, 9)).rejects.toThrow(/larger than/);
    // A declared length over the cap is refused before reading.
    await expect(d.download(ID, 100)).rejects.toThrow(/larger than/);
  });

  it("redacts ids in an error", async () => {
    stubFetch([() => new Response(`{"error":"File not found: ${ID}"}`, { status: 404 })]);
    const e = (await driveWithToken("tok").folder(ID).catch((x: unknown) => x)) as Error;
    expect(e.message).toMatch(/-> 404/);
    expect(e.message).not.toContain(ID);
  });

  it("refuses something that is not a Drive id before any call", async () => {
    const calls = stubFetch([]);
    await expect(driveWithToken("tok").list("x' or name contains 'a")).rejects.toThrow("That is not a Drive id.");
    expect(calls).toHaveLength(0);
    expect(() => checkDriveId("short")).toThrow();
    expect(checkDriveId(ID)).toBe(ID);
  });
});
