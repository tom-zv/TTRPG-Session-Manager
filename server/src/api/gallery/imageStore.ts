import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { GALLERY_LIMITS } from "shared/domain/gallery/gallery.js";
import { galleryRoot } from "src/config/server-config.js";
import { privateMediaDirectory } from "src/config/privateMedia.js";
import { HttpError } from "../HttpErrors.js";

export const digest = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
export type Variant = "display" | "thumb";
export interface StoredAsset { key: string; digest: string }

export function privateDirectory(dir = galleryRoot()) {
  return privateMediaDirectory(dir);
}

// libvips may expose just the first frame of APNG. The animation control chunk precedes IDAT.
function animatedPng(bytes: Buffer) {
  for (let pos = 8; pos + 12 <= bytes.length; pos += 12 + bytes.readUInt32BE(pos)) {
    const type = bytes.toString("ascii", pos + 4, pos + 8);
    if (type === "acTL") return true;
    if (type === "IDAT") break;
  }
  return false;
}

export async function prepare(bytes: Buffer) {
  if (bytes.length > GALLERY_LIMITS.bytes) throw new HttpError(413, "Image exceeds 20 MiB");
  try {
    const decoder = sharp(bytes, { limitInputPixels: GALLERY_LIMITS.pixels, failOn: "warning" });
    const meta = await decoder.metadata();
    const format = meta.format === "heif" && meta.compression === "av1" ? "avif" : meta.format;
    if (!["png", "jpeg", "webp", "avif"].includes(format)) throw new Error("Unsupported format");
    if ((meta.pages ?? 1) > 1 || (format === "png" && animatedPng(bytes))) throw new HttpError(415, "Animated images cannot be shared");
    const render = (size: number) => decoder.clone().autoOrient()
      .resize(size, size, { fit: "inside", withoutEnlargement: true }).webp({ quality: 90 }).toBuffer();
    const display = await render(2560);
    const thumb = await render(320);
    return { display, thumb, mime: "image/" + format, ...meta.autoOrient };
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(415, "Choose a still PNG, JPEG, WebP or AVIF image up to 40 megapixels");
  }
}

export async function publish(bytes: Buffer) {
  return store(bytes, randomUUID());
}

// A cover belongs to the global audio library. Its key can never address a campaign asset.
export function coverAsset(hash: string): StoredAsset {
  if (!/^[a-f0-9]{64}$/.test(hash)) throw new HttpError(404, "Cover unavailable");
  return { key: "cover-" + hash, digest: hash };
}

export async function importCover(bytes: Buffer) {
  const asset = coverAsset(digest(bytes));
  try {
    await store(bytes, asset.key);
  } catch (error) {
    if (!(error instanceof Error && "code" in error &&
      (error.code === "ENOTEMPTY" || error.code === "EEXIST"))) throw error;
  }
  const original = await readFile(path.join(await privateDirectory(), asset.key, "original"));
  if (!original.equals(bytes)) throw new Error("Stored cover differs from the input");
  await variantBytes(asset, "display");
  await variantBytes(asset, "thumb");
  return `/audio/covers/${asset.digest}.webp`;
}

async function store(bytes: Buffer, key: string) {
  const { display, thumb, ...meta } = await prepare(bytes);
  const root = await privateDirectory();
  const staging = path.join(root, "." + randomUUID());
  const directory = path.join(root, key);
  await mkdir(staging, { recursive: true, mode: 0o700 });
  try {
    await writeFile(path.join(staging, "original"), bytes);
    await writeFile(path.join(staging, "display"), display);
    await writeFile(path.join(staging, "thumb"), thumb);
    await rename(staging, directory);
    return { ...meta, key, digest: digest(bytes), byteCount: bytes.length,
      discard: () => rm(directory, { recursive: true, force: true }) };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export async function variantBytes(asset: StoredAsset, variant: Variant) {
  const file = path.join(await privateDirectory(), asset.key, variant);
  try {
    const bytes = await readFile(file);
    if (bytes.length) return bytes;
    throw new Error("Empty gallery derivative");
  } catch {
    // Derivatives can be rebuilt from a backup containing only originals.
    const temporary = file + "." + randomUUID();
    try {
      const original = await readFile(path.join(path.dirname(file), "original"));
      if (digest(original) !== asset.digest) throw new Error("Original changed");
      const data = (await prepare(original))[variant];
      await writeFile(temporary, data);
      await rename(temporary, file);
      return data;
    } catch {
      throw new HttpError(503, "Image unavailable. Check the gallery backup.");
    } finally {
      await rm(temporary, { force: true });
    }
  }
}
