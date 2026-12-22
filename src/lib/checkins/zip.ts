/**
 * Minimal zip reader for WhatsApp chat exports, on `node:zlib` only. It reads the central directory and inflates
 * an entry only when asked. Stored and deflated entries only; encrypted entries and ZIP64 archives are refused.
 * Entry names are labels to look things up by, never file paths: nothing here touches the disk.
 */
import { crc32, inflateRawSync } from "node:zlib";

export class ZipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZipError";
  }
}

export type ZipEntry = { name: string; size: number };

/** An entry's name without its folders. */
export const baseName = (name: string): string => name.slice(name.lastIndexOf("/") + 1);

export type ZipReader = {
  /** Files in the archive, in central-directory order. Directories and `__MACOSX/` entries are left out. */
  entries: ZipEntry[];
  /** The entry's bytes, inflated now and checked against its declared size and CRC-32. */
  read(name: string): Buffer;
};

type Located = ZipEntry & { method: number; crc: number; compressedSize: number; localOffset: number };

const EOCD_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;
const EOCD_SIZE = 22;
/** The end record plus the longest possible comment. */
const EOCD_SEARCH = EOCD_SIZE + 0xffff;

function findEndRecord(buf: Buffer): number {
  const stop = Math.max(0, buf.length - EOCD_SEARCH);
  for (let i = buf.length - EOCD_SIZE; i >= stop; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG && i + EOCD_SIZE + buf.readUInt16LE(i + 20) === buf.length) return i;
  }
  throw new ZipError("Not a zip file");
}

export function openZip(input: Uint8Array): ZipReader {
  const buf = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (buf.length < EOCD_SIZE) throw new ZipError("Not a zip file");
  const eocd = findEndRecord(buf);
  const disk = buf.readUInt16LE(eocd + 4);
  const cdDisk = buf.readUInt16LE(eocd + 6);
  const countHere = buf.readUInt16LE(eocd + 8);
  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || countHere === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new ZipError("ZIP64 archives are not supported");
  }
  if (disk !== 0 || cdDisk !== 0 || countHere !== count) throw new ZipError("Split zip archives are not supported");
  if (cdOffset + cdSize > eocd) throw new ZipError("The zip file is truncated or damaged");

  const found = new Map<string, Located>();
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    if (p + 46 > eocd || buf.readUInt32LE(p) !== CENTRAL_SIG) throw new ZipError("The zip file is truncated or damaged");
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const compressedSize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const diskStart = buf.readUInt16LE(p + 34);
    const localOffset = buf.readUInt32LE(p + 42);
    const end = p + 46 + nameLen + extraLen + commentLen;
    if (end > eocd) throw new ZipError("The zip file is truncated or damaged");
    const rawName = buf.subarray(p + 46, p + 46 + nameLen);
    const name = rawName.toString(flags & 0x800 ? "utf8" : "latin1");
    p = end;

    if (compressedSize === 0xffffffff || size === 0xffffffff || localOffset === 0xffffffff || diskStart === 0xffff) {
      throw new ZipError("ZIP64 archives are not supported");
    }
    if (name.endsWith("/") || name.startsWith("__MACOSX/")) continue;
    if (flags & 0x1) throw new ZipError(`Encrypted zip entries are not supported: ${name}`);
    if (method !== 0 && method !== 8) throw new ZipError(`Unsupported compression method ${method}: ${name}`);
    if (found.has(name)) throw new ZipError(`The zip has two entries named ${name}`);
    found.set(name, { name, size, method, crc, compressedSize, localOffset });
  }

  return {
    entries: [...found.values()].map(({ name, size }) => ({ name, size })),
    read(name) {
      const e = found.get(name);
      if (!e) throw new ZipError(`No entry named ${name} in the zip`);
      const lh = e.localOffset;
      if (lh + 30 > buf.length || buf.readUInt32LE(lh) !== LOCAL_SIG) throw new ZipError(`Damaged zip entry: ${name}`);
      const start = lh + 30 + buf.readUInt16LE(lh + 26) + buf.readUInt16LE(lh + 28);
      if (start + e.compressedSize > buf.length) throw new ZipError(`Truncated zip entry: ${name}`);
      const data = buf.subarray(start, start + e.compressedSize);
      let out: Buffer;
      if (e.method === 0) {
        out = data;
      } else {
        try {
          // maxOutputLength must be at least 1; a declared size of 0 still inflates to nothing.
          out = inflateRawSync(data, { maxOutputLength: Math.max(1, e.size) });
        } catch {
          throw new ZipError(`Damaged zip entry: ${name}`);
        }
      }
      if (out.length !== e.size) throw new ZipError(`Zip entry has the wrong size: ${name}`);
      if (crc32(out) >>> 0 !== e.crc) throw new ZipError(`Zip entry fails its CRC check: ${name}`);
      return out;
    },
  };
}
