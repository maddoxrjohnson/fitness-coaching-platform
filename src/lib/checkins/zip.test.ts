import { describe, expect, it } from "vitest";
import { openZip, ZipError } from "./zip";
import { makeZip } from "./zip-test-helpers";

const text = "[11/2/26, 8:00:00 AM] Jordan Test: hello\n".repeat(50);

describe("openZip", () => {
  it("reads stored and deflated entries, skipping folders and __MACOSX", () => {
    const zip = makeZip([
      { name: "_chat.txt", data: text },
      { name: "00000001-PHOTO-2026-11-02-08-00-00.jpg", data: new Uint8Array([1, 2, 3, 4]), method: 0 },
      { name: "media/", data: "" },
      { name: "__MACOSX/._chat.txt", data: "junk" },
      { name: "empty.txt", data: "" },
    ]);
    const z = openZip(zip);
    expect(z.entries).toEqual([
      { name: "_chat.txt", size: text.length },
      { name: "00000001-PHOTO-2026-11-02-08-00-00.jpg", size: 4 },
      { name: "empty.txt", size: 0 },
    ]);
    expect(z.read("_chat.txt").toString("utf8")).toBe(text);
    expect([...z.read("00000001-PHOTO-2026-11-02-08-00-00.jpg")]).toEqual([1, 2, 3, 4]);
    expect(z.read("empty.txt").length).toBe(0);
    expect(() => z.read("missing.txt")).toThrow(ZipError);
  });

  it("reads UTF-8 names when flagged", () => {
    const z = openZip(makeZip([{ name: "WhatsApp Chat - Zoë Test.txt", data: "x" }]));
    expect(z.entries[0].name).toBe("WhatsApp Chat - Zoë Test.txt");
  });

  it("throws on a bad CRC only when the entry is read", () => {
    const z = openZip(makeZip([{ name: "a.txt", data: text, crc: 1234 }]));
    expect(() => z.read("a.txt")).toThrow(/CRC/);
  });

  it("reads entries whose sizes are in a data descriptor", () => {
    const z = openZip(makeZip([{ name: "_chat.txt", data: text, dataDescriptor: true }, { name: "b.txt", data: "second" }]));
    expect(z.read("_chat.txt").toString("utf8")).toBe(text);
    expect(z.read("b.txt").toString("utf8")).toBe("second");
  });

  it("refuses a truncated archive", () => {
    const zip = makeZip([{ name: "a.txt", data: text }]);
    expect(() => openZip(zip.subarray(0, zip.length - 5))).toThrow(ZipError);
    expect(() => openZip(zip.subarray(10))).toThrow(ZipError);
  });

  it("refuses encrypted entries and duplicate names", () => {
    expect(() => openZip(makeZip([{ name: "a.txt", data: "x", flags: 1 }]))).toThrow(/Encrypted/);
    expect(() => openZip(makeZip([{ name: "a.txt", data: "x" }, { name: "a.txt", data: "y" }]))).toThrow(/two entries/);
  });

  it("refuses something that is not a zip", () => {
    expect(() => openZip(Buffer.from("just some text, not an archive at all"))).toThrow(/Not a zip/);
    expect(() => openZip(new Uint8Array(0))).toThrow(/Not a zip/);
  });

  it("refuses an entry whose data inflates past its declared size", () => {
    const zip = makeZip([{ name: "a.txt", data: text }]);
    // Shrink the declared size in the central directory: the inflate cap stops at that size.
    const cd = zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    zip.writeUInt32LE(10, cd + 24);
    expect(() => openZip(zip).read("a.txt")).toThrow(ZipError);
  });
});
