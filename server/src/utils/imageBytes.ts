/** What an uploaded picture really is, by its bytes and never by its name. */
import { crc32 } from "node:zlib";

export type ImageType = "image/png" | "image/jpeg" | "image/gif" | "image/webp";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_MAX_CHUNK_LENGTH = 0x7fffffff;

/** An ASCII-letter chunk type, as the PNG format requires. */
function isPngChunkType(type: Buffer): boolean {
  return type.every((byte) => (byte >= 0x41 && byte <= 0x5a) || (byte >= 0x61 && byte <= 0x7a));
}

/**
 * A complete PNG: the signature, then whole chunks (length, type, data, matching CRC), starting
 * with a 13-byte IHDR of non-zero size, with at least one IDAT, and ending with an empty IEND at
 * the last byte.
 */
function isCompletePng(bytes: Buffer): boolean {
  if (bytes.length < PNG_SIGNATURE.length || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return false;
  let offset = PNG_SIGNATURE.length;
  let sawData = false;
  for (let index = 0; offset + 12 <= bytes.length; index++) {
    const length = bytes.readUInt32BE(offset);
    if (length > PNG_MAX_CHUNK_LENGTH || offset + 12 + length > bytes.length) return false;
    const typeBytes = bytes.subarray(offset + 4, offset + 8);
    if (!isPngChunkType(typeBytes)) return false;
    const type = typeBytes.toString("latin1");
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    if (crc32(bytes.subarray(offset + 4, offset + 8 + length)) !== bytes.readUInt32BE(offset + 8 + length)) {
      return false;
    }
    if ((index === 0) !== (type === "IHDR")) return false;
    if (type === "IHDR" && (length !== 13 || data.readUInt32BE(0) === 0 || data.readUInt32BE(4) === 0)) {
      return false;
    }
    if (type === "IDAT") sawData = true;
    offset += 12 + length;
    if (type === "IEND") return length === 0 && sawData && offset === bytes.length;
  }
  return false;
}

/** Start-of-frame markers that carry a frame header (SOF0–3, 5–7, 9–11, 13–15). */
function isJpegFrameMarker(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}

/**
 * A complete JPEG: SOI, then whole marker segments, a frame header of non-zero size before the
 * first scan, and entropy-coded data (with FF00 stuffing and RST markers) that reaches EOI. Bytes
 * after EOI are allowed, as cameras and editors append trailers there.
 */
function isCompleteJpeg(bytes: Buffer): boolean {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return false;
  let offset = 2;
  let sawFrame = false;
  for (;;) {
    if (bytes[offset] !== 0xff) return false;
    while (bytes[offset] === 0xff) offset++; // fill bytes before a marker
    if (offset >= bytes.length) return false;
    const marker = bytes[offset++];
    // Only segments with a length may come between scans; SOI, EOI here, RSTn and TEM may not.
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) return false;
    if (offset + 2 > bytes.length) return false;
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length) return false;
    if (isJpegFrameMarker(marker)) {
      if (length < 8 || bytes.readUInt16BE(offset + 3) === 0 || bytes.readUInt16BE(offset + 5) === 0) return false;
      sawFrame = true;
    }
    offset += length;
    if (marker !== 0xda) continue;

    // Start of scan: entropy-coded data runs until the next marker that is not stuffing or RSTn.
    if (!sawFrame) return false;
    for (;;) {
      if (offset + 1 >= bytes.length) return false;
      if (bytes[offset] !== 0xff) {
        offset++;
        continue;
      }
      const next = bytes[offset + 1];
      if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) offset += 2;
      else if (next === 0xff) offset++;
      else if (next === 0xd9) return true;
      else break; // another segment, such as the tables before a progressive scan
    }
  }
}

/** A GIF's signature with its screen size, and a WebP's RIFF header with all the bytes it counts. */
function isGif(bytes: Buffer): boolean {
  return bytes.length >= 14 && /^GIF8[79]a/.test(bytes.toString("latin1", 0, 6));
}

function isWebp(bytes: Buffer): boolean {
  return bytes.length >= 16 && bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP"
    && bytes.readUInt32LE(4) + 8 <= bytes.length;
}

const CHECKS: Record<ImageType, (bytes: Buffer) => boolean> = {
  "image/png": isCompletePng, "image/jpeg": isCompleteJpeg, "image/gif": isGif, "image/webp": isWebp,
};

/** True when the bytes are a file of the declared type: a whole one for PNG and JPEG. */
export const isCompleteImage = (type: ImageType, bytes: Buffer): boolean => CHECKS[type](bytes);

/** The type the bytes are of, or null for anything else. */
export const imageTypeOf = (bytes: Buffer): ImageType | null =>
  (Object.keys(CHECKS) as ImageType[]).find(type => CHECKS[type](bytes)) ?? null;
