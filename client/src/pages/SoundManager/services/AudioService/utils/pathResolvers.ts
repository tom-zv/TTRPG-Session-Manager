import { getYTAudioURL } from '../../../api/AudioApi.js';

/** Stored paths are relative to the public directory and must resolve from the site root. */
export async function resolveAudioSource(file: { path?: string | null; url?: string | null }): Promise<string> {
  if (file.path) return `/${file.path.replace(/\\/g, "/").replace(/^\/+/, "").split("/").map(encodeURIComponent).join("/")}`;
  return resolveAudioUrl(file.url);
}

/**
 * Resolve a URL, handling special cases.
 */
export async function resolveAudioUrl(
  url: string | undefined | null
): Promise<string> {
  if (!url) return "";
  
  if (url.includes("youtube.com") || url.includes("youtu.be")) {
    try {
      const resolved = await getYTAudioURL(url);
      return resolved;
    } catch (error) {
      console.error("Error resolving YouTube URL:", error);
      return "";
    }
  }

  return url;
}
