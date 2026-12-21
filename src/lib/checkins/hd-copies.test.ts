import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import type { ExportMessage } from "./export-parse";
import { MAX_PAIR_SCAN, findSmallCopies } from "./hd-copies";

const T0 = Date.parse("2026-11-02T16:30:30Z");

const cellsFor = (seed: number) => Buffer.from(Array.from({ length: 64 }, (_, i) => 64 + ((i * 37 + seed * 101) * (seed + 3)) % 128));
const image = (seed: number, width: number, height: number) =>
  sharp(cellsFor(seed), { raw: { width: 8, height: 8, channels: 1 } }).resize(width, height, { kernel: "cubic", fit: "fill" });
/** A fake picture: smooth blocks of grey from a seed, the same at any size. */
const picture = (seed: number, width: number, height: number) => image(seed, width, height).jpeg({ quality: 90 }).toBuffer();
/** The same picture with every grey level raised, to place a photo at a known difference. */
const brighter = async (seed: number, width: number, height: number, levels: number) =>
  sharp(await image(seed, width, height).png().toBuffer()).linear(1, levels).jpeg({ quality: 90 }).toBuffer();

describe("findSmallCopies", () => {
  const files = new Map<string, Buffer>();
  const add = (name: string, bytes: Buffer) => files.set(name, bytes);
  const msg = (name: string, line: number, seconds = 0, text = "") =>
    ({ fingerprint: name, line, text, at: new Date(T0 + seconds * 1000) }) as ExportMessage;
  const read = (m: ExportMessage) => files.get(m.fingerprint) ?? null;
  const find = async (photos: ExportMessage[], dayOf: (m: ExportMessage) => string = () => "2026-11-02") =>
    (await findSmallCopies(photos, read, dayOf)).map((c) => `${c.small.fingerprint}>${c.full.fingerprint}`).sort();

  beforeAll(async () => {
    add("s1", await picture(1, 768, 1024));
    add("s2", await picture(2, 768, 1024));
    add("f1", await picture(1, 1536, 2048));
    add("f2", await picture(2, 1536, 2048));
    add("other", await picture(9, 1536, 2048));
    add("wide", await picture(1, 2048, 2048));
    add("not-much-larger", await picture(1, 1152, 1536));
    add("standard-retake", await picture(1, 1200, 1600));
    add("full-large", await picture(1, 3600, 4800));
    add("broken", Buffer.from("not a photo"));
    add("gif", await image(1, 1536, 2048).gif().toBuffer());
    add("just-over", await picture(1, 769, 1025));
    add("close", await brighter(1, 1536, 2048, 3));
    add("further", await brighter(1, 1536, 2048, 8));
  });

  it("finds each small copy in a run of small copies then full photos", async () => {
    expect(await find([msg("s1", 1), msg("s2", 2, 1), msg("f1", 3, 1), msg("f2", 4, 2)])).toEqual(["s1>f1", "s2>f2"]);
  });

  it("matches by the picture, not the position", async () => {
    expect(await find([msg("s1", 1), msg("s2", 2), msg("f2", 3, 1), msg("f1", 4, 1)])).toEqual(["s1>f1", "s2>f2"]);
  });

  it("keeps a small photo beside a full photo of something else", async () => {
    expect(await find([msg("s1", 1), msg("other", 2, 1)])).toEqual([]);
  });

  it("pairs only under the difference limit", async () => {
    expect(await find([msg("s1", 1), msg("close", 2, 1)])).toEqual(["s1>close"]);
    expect(await find([msg("s1", 1), msg("further", 2, 1)])).toEqual([]);
  });

  it("keeps a small photo sent after the full one, or too long before it", async () => {
    expect(await find([msg("f1", 1), msg("s1", 2, 1)])).toEqual([]);
    expect(await find([msg("s1", 1), msg("f1", 2, 6)])).toEqual([]);
  });

  it("keeps photos of another shape, or not much larger", async () => {
    expect(await find([msg("s1", 1), msg("wide", 2, 1)])).toEqual([]);
    expect(await find([msg("s1", 1), msg("not-much-larger", 2, 1)])).toEqual([]);
  });

  it("never takes a photo over 1024 for a small copy", async () => {
    expect(await find([msg("standard-retake", 1), msg("full-large", 2, 1)])).toEqual([]);
    expect(await find([msg("standard-retake", 1), msg("s1", 2, 3), msg("full-large", 3, 4)])).toEqual(["s1>full-large"]);
  });

  it("takes 1024 as the limit for a small copy, to the pixel", async () => {
    expect(await find([msg("just-over", 1), msg("f1", 2, 1)])).toEqual([]);
  });

  it("does not pair across two spellings of a sender", async () => {
    const small = { ...msg("s1", 1), sender: "Sam Lee" };
    const full = { ...msg("f1", 2, 1), sender: "sam lee" };
    expect(await find([small, full])).toEqual([]);
  });

  it("gives a full photo to its closest small copy and keeps the other", async () => {
    add("s1-retake", await brighter(1, 768, 1024, 3));
    expect(await find([msg("s1-retake", 1), msg("s1", 2), msg("f2", 3, 1), msg("f1", 4, 1)])).toEqual(["s1>f1"]);
  });

  it("keeps a near twin when its own full photo cannot be read", async () => {
    add("s1-retake", await brighter(1, 768, 1024, 3));
    add("f-unreadable", Buffer.from("cut short"));
    const found = await find([msg("s1-retake", 1), msg("s1", 2), msg("f-unreadable", 3, 1), msg("f1", 4, 1)]);
    expect(found).toEqual(["s1>f1"]);
  });

  it("keeps photos it cannot read, and a small copy of a full photo the store would refuse", async () => {
    expect(await find([msg("broken", 1), msg("missing", 2), msg("s1", 3), msg("f1", 4, 1)])).toEqual(["s1>f1"]);
    expect(await find([msg("s1", 1), msg("gif", 2, 1)])).toEqual([]);
  });

  it("does not pair across the client's midnight", async () => {
    const day = (m: ExportMessage) => (m.line === 1 ? "2026-11-02" : "2026-11-03");
    expect(await find([msg("s1", 1), msg("f1", 2, 1)], day)).toEqual([]);
  });

  it("keeps a small copy whose caption the full photo does not carry", async () => {
    expect(await find([msg("s1", 1, 0, "front pose"), msg("f1", 2, 1)])).toEqual([]);
    expect(await find([msg("s1", 1, 0, "front pose"), msg("f1", 2, 1, "front pose")])).toEqual(["s1>f1"]);
  });

  it("reads a file once however many messages name it, and pairs a crafted run of them quickly", async () => {
    // A crafted export: 2,000 lines at one second naming one small copy, then its full photo.
    const fileOf = new Map<string, string>();
    const many = Array.from({ length: 2_000 }, (_, i) => {
      const m = msg(`copy-${i}`, i + 1);
      fileOf.set(m.fingerprint, "s1");
      return m;
    });
    const full = msg("f1", 2_001, 1);
    fileOf.set(full.fingerprint, "f1");
    const reads = new Map<string, number>();
    const readFile = (m: ExportMessage) => {
      const file = fileOf.get(m.fingerprint)!;
      reads.set(file, (reads.get(file) ?? 0) + 1);
      return files.get(file) ?? null;
    };
    const found = await findSmallCopies([...many, full], readFile, () => "2026-11-02", (m) => fileOf.get(m.fingerprint)!);
    // Each file is read once for its shape and once for its thumbnail.
    expect(Object.fromEntries(reads)).toEqual({ s1: 2, f1: 2 });
    expect(found).toHaveLength(1);
    expect(found[0].full).toBe(full);
  });

  it(`looks at most ${MAX_PAIR_SCAN} photos past a small copy, keeping both when its full photo is further`, async () => {
    // The small copy, then `between` photos of something else at the same second, then its full photo.
    const run = (between: number) => {
      const fileOf = new Map<string, string>([["s1", "s1"], ["f1", "f1"]]);
      const others = Array.from({ length: between }, (_, i) => {
        const m = msg(`other-${i}`, i + 2);
        fileOf.set(m.fingerprint, "other");
        return m;
      });
      const file = (m: ExportMessage) => fileOf.get(m.fingerprint)!;
      return findSmallCopies([msg("s1", 1), ...others, msg("f1", between + 2, 1)], (m) => files.get(file(m)) ?? null, () => "2026-11-02", file);
    };
    expect((await run(MAX_PAIR_SCAN - 1)).map((c) => `${c.small.fingerprint}>${c.full.fingerprint}`)).toEqual(["s1>f1"]);
    expect(await run(MAX_PAIR_SCAN)).toEqual([]);
  });

  it("reads turned photos by their shown shape", async () => {
    const upright = await image(1, 768, 1024).png().toBuffer();
    add("s-turned", await sharp(upright).rotate(-90).withMetadata({ orientation: 6 }).jpeg({ quality: 90 }).toBuffer());
    expect(await find([msg("s-turned", 1), msg("f1", 2, 1)])).toEqual(["s-turned>f1"]);
  });
});
