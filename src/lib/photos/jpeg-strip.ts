/**
 * Lossless JPEG metadata strip: copies the image segments and scan data byte for byte and drops
 * every metadata segment, so the pixels are never re-encoded.
 *
 * Kept: SOI; a JFIF APP0 cut to its 14-byte header with the thumbnail size set to 0x0; an ICC
 * profile APP2 (colour); an Adobe APP14 cut to its 12-byte header (needed to decode some colour
 * transforms); and only the segments needed to decode the image (frame headers, Huffman,
 * arithmetic and quantisation tables, restart interval, scans, a 4-byte DNL).
 * Dropped: APP1 (EXIF incl. GPS and the embedded thumbnail, XMP), JFXX (a thumbnail), other APP2
 * data (MPF, which points at extra images), APP3-APP13 (IPTC is APP13), APP15, COM, and anything
 * after EOI (secondary images, maker trailers, motion-photo video).
 *
 * Throws on anything else, including any reserved or unknown marker; the caller then re-encodes.
 */

const startsWith = (b: Uint8Array, ascii: string) =>
  b.length >= ascii.length && [...ascii].every((ch, k) => b[k] === ch.charCodeAt(0));

/** Frame headers (SOF0-3, 5-7, 9-11, 13-15), DHT, DAC, DQT, DRI. SOS and DNL are handled apart. */
const DECODE_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf, 0xc4, 0xcc, 0xdb, 0xdd,
]);

/** The payload to write for a segment, or null to drop it. Throws on a segment that is not allowed. */
function keptPayload(marker: number, payload: Uint8Array): Uint8Array | null {
  if (marker === 0xda) return payload;
  if (marker === 0xdc) {
    if (payload.length !== 2) throw new Error("JPEG DNL segment has the wrong length");
    return payload;
  }
  if (DECODE_MARKERS.has(marker)) return payload;
  if (marker === 0xfe) return null; // COM
  if (marker >= 0xe0 && marker <= 0xef) {
    if (marker === 0xe0 && startsWith(payload, "JFIF\0") && payload.length >= 14) {
      const header = Uint8Array.from(payload.subarray(0, 14));
      header[12] = 0; // thumbnail width
      header[13] = 0; // thumbnail height
      return header;
    }
    if (marker === 0xe2 && startsWith(payload, "ICC_PROFILE\0")) return payload;
    if (marker === 0xee && startsWith(payload, "Adobe") && payload.length >= 12) return payload.subarray(0, 12);
    return null;
  }
  throw new Error(`JPEG has a segment that is not needed to decode it (0x${marker.toString(16)})`);
}

export function stripJpegMetadata(input: Uint8Array): Buffer {
  const b = input;
  const n = b.length;
  if (n < 4 || b[0] !== 0xff || b[1] !== 0xd8) throw new Error("not a JPEG");
  const out: Uint8Array[] = [Uint8Array.of(0xff, 0xd8)];
  let i = 2;
  let sawScan = false;
  for (;;) {
    if (i >= n) throw new Error("JPEG ends before its end marker");
    if (b[i] !== 0xff) throw new Error("JPEG segment does not start with a marker");
    while (i < n && b[i] === 0xff) i++; // fill bytes
    if (i >= n) throw new Error("JPEG ends inside a marker");
    const marker = b[i++];
    if (marker === 0xd9) {
      if (!sawScan) throw new Error("JPEG has no image data");
      out.push(Uint8Array.of(0xff, 0xd9));
      break; // anything after EOI is dropped
    }
    if (marker === 0x00 || marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      throw new Error("unexpected JPEG marker outside image data");
    }
    if (i + 2 > n) throw new Error("JPEG ends inside a segment length");
    const len = (b[i] << 8) | b[i + 1];
    if (len < 2 || i + len > n) throw new Error("JPEG segment length is out of range");
    const payload = b.subarray(i + 2, i + len);
    const kept = keptPayload(marker, payload);
    if (kept) {
      const keptLen = kept.length + 2;
      out.push(Uint8Array.of(0xff, marker, keptLen >> 8, keptLen & 0xff), kept);
    }
    i += len;
    if (marker === 0xda) {
      sawScan = true;
      const start = i;
      // Entropy-coded data runs until a marker that is not a stuffed 0xFF00 or a restart marker.
      for (;;) {
        if (i + 1 >= n) throw new Error("JPEG ends inside image data");
        if (b[i] === 0xff) {
          const next = b[i + 1];
          if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) {
            i += 2;
            continue;
          }
          if (next === 0xff) {
            i++; // fill byte; the marker comes after it
            continue;
          }
          break;
        }
        i++;
      }
      out.push(b.subarray(start, i));
    }
  }
  return Buffer.concat(out);
}
