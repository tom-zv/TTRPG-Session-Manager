import { lookup } from "node:dns/promises";
import { get as httpGet, type IncomingMessage } from "node:http";
import { get as httpsGet } from "node:https";
import ipaddr from "ipaddr.js";
import { GALLERY_LIMITS } from "shared/domain/gallery/gallery.js";
import { HttpError, ValidationError } from "../HttpErrors.js";
import { prepare } from "./imageStore.js";

export function publicAddress(address: string) {
  const ip = ipaddr.parse(address);
  return ip.range() === "unicast" && (ip.kind() === "ipv4" || (ip.toByteArray()[0] & 0xe0) === 0x20);
}

function destination(raw: string, base?: URL) {
  const url = URL.parse(raw, base);
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password || raw.length > 8192) {
    throw new ValidationError("Paste a direct public HTTP or HTTPS image URL");
  }
  return url;
}

async function download(url: URL, signal: AbortSignal, redirects = 0): Promise<Buffer> {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = await lookup(host, { all: true });
  if (!addresses.length || !addresses.every(item => publicAddress(item.address))) {
    throw new ValidationError("Only images from public addresses can be imported");
  }
  // Pin the validated address. Keep the original hostname for Host and TLS verification.
  const chosen = addresses.find(item => item.family === 4) ?? addresses[0];
  const get = url.protocol === "https:" ? httpsGet : httpGet;
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    get(url, {
      signal, agent: false, family: chosen.family,
      lookup: (_host, _options, cb) => cb(null, chosen.address, chosen.family),
      headers: { Accept: "image/png,image/jpeg,image/webp,image/avif" },
    }, resolve).once("error", reject);
  });
  try {
    const { statusCode, headers } = response;
    if (statusCode && [301, 302, 303, 307, 308].includes(statusCode) && headers.location && redirects < 3) {
      return download(destination(headers.location, url), signal, redirects + 1);
    }
    if (statusCode !== 200) throw new Error("Download failed");
    const parts: Buffer[] = [];
    let size = 0;
    for await (const chunk of response) {
      const part = Buffer.from(chunk);
      size += part.length;
      if (size > GALLERY_LIMITS.bytes) throw new HttpError(413, "Image exceeds 20 MiB");
      parts.push(part);
    }
    return Buffer.concat(parts);
  } finally {
    response.destroy();
  }
}

export async function urlPreview(raw: string) {
  const signal = AbortSignal.timeout(12_000);
  try {
    const bytes = await Promise.race([
      download(destination(raw), signal),
      new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true })),
    ]);
    const { mime } = await prepare(bytes);
    return { bytes, mime };
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(502, "Couldn't download this image. Try copying and pasting the picture.");
  }
}
