import { crc32, inflateSync } from "node:zlib";
import { iconByteLimit } from "shared/domain/encounters/dnd5e/catalog.js";

/** Static, non-interlaced PNG. Check chunk framing and pixel data, not the filename or declared MIME. */
export function isIconPng(data: Buffer): boolean {
  if (data.length > iconByteLimit || !data.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) return false;
  const pixels: Buffer[] = [];
  let stride = 0, height = 0, palette = false, indexed = false;
  for (let offset = 8; offset + 12 <= data.length;) {
    const size = data.readUInt32BE(offset);
    const end = offset + 8 + size;
    if (end + 4 > data.length || data.readUInt32BE(end) !== crc32(data.subarray(offset + 4, end))) return false;
    const name = data.toString("latin1", offset + 4, offset + 8);
    const chunk = data.subarray(offset + 8, end);
    if (offset === 8) {
      if (name !== "IHDR" || size !== 13 || chunk[10] || chunk[11] || chunk[12]) return false;
      const width = chunk.readUInt32BE(0);
      height = chunk.readUInt32BE(4);
      const depth = chunk[8], type = chunk[9], channels = [1, 0, 3, 1, 2, 0, 4][type];
      indexed = type === 3;
      if (!width || !height || width > 1024 || height > 1024 || !channels ||
          ![1, 2, 4, 8, 16].includes(depth) || (indexed && depth === 16) || (depth < 8 && type !== 0 && !indexed)) return false;
      stride = 1 + Math.ceil(width * depth * channels / 8);
    } else if (name === "PLTE") {
      if (!size || size > 768 || size % 3 || pixels.length) return false;
      palette = true;
    } else if (name === "IDAT") {
      if (indexed && !palette) return false;
      pixels.push(chunk);
    } else if (name === "IEND") {
      if (size || end + 4 !== data.length || !pixels.length) return false;
      try {
        const image = inflateSync(Buffer.concat(pixels), { maxOutputLength: height * stride });
        if (image.length !== height * stride) return false;
        for (let y = 0; y < height; y++) if (image[y * stride] > 4) return false;
        return true;
      } catch { return false; }
    } else if (!/^[a-z][A-Za-z]{3}$/.test(name) || name === "acTL") return false;
    offset = end + 4;
  }
  return false;
}
