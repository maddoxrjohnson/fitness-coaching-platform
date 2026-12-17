/**
 * Test-only zip writer: builds small archives for the zip reader and importer tests, and fake iPhone chat exports.
 * Not used by the app.
 */
import { crc32, deflateRawSync } from "node:zlib";

export type TestZipFile = {
  name: string;
  data: Uint8Array | string;
  /** 0 stored, 8 deflate (default). */
  method?: 0 | 8;
  /** Extra general-purpose flag bits (bit 11, UTF-8 names, is always set). */
  flags?: number;
  /** Overrides the recorded CRC-32, to test a mismatch. */
  crc?: number;
  /** Flag bit 3: zero CRC and sizes in the local header, the real ones in a descriptor after the data. */
  dataDescriptor?: boolean;
};

export function makeZip(files: readonly TestZipFile[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const data = typeof f.data === "string" ? Buffer.from(f.data, "utf8") : Buffer.from(f.data);
    const method = f.method ?? 8;
    const body = method === 8 ? deflateRawSync(data) : data;
    const name = Buffer.from(f.name, "utf8");
    const flags = 0x800 | (f.flags ?? 0) | (f.dataDescriptor ? 0x8 : 0);
    const crc = f.crc ?? crc32(data) >>> 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    if (!f.dataDescriptor) {
      local.writeUInt32LE(crc, 14);
      local.writeUInt32LE(body.length, 18);
      local.writeUInt32LE(data.length, 22);
    }
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, body);
    let descriptorLen = 0;
    if (f.dataDescriptor) {
      const d = Buffer.alloc(16);
      d.writeUInt32LE(0x08074b50, 0);
      d.writeUInt32LE(crc, 4);
      d.writeUInt32LE(body.length, 8);
      d.writeUInt32LE(data.length, 12);
      locals.push(d);
      descriptorLen = d.length;
    }

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + body.length + descriptorLen;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

export type ExportLine = { date: string; time: string; sender: string; body?: string; photo?: Buffer; ext?: "jpg" | "png"; notInZip?: boolean };

/** A fake iPhone chat export zip. Dates read M/D/YY; photos are numbered from `seq` as iPhone does. */
export function makeExportZip(lines: readonly ExportLine[], seq = 1): Buffer {
  const files: TestZipFile[] = [];
  const text = lines.map((m) => {
    let body = m.body ?? "";
    if (m.photo) {
      const name = `${String(seq++).padStart(8, "0")}-PHOTO-${`${m.date}-${m.time}`.replace(/[^0-9A-Za-z]+/g, "-")}.${m.ext ?? "jpg"}`;
      if (!m.notInZip) files.push({ name, data: m.photo, method: 0 });
      body = `\u200e<attached: ${name}>`;
    }
    return `[${m.date}, ${m.time.replace(" ", "\u202f")}] ${m.sender}: ${body}`;
  });
  return makeZip([{ name: "_chat.txt", data: text.join("\n") + "\n" }, ...files]);
}
