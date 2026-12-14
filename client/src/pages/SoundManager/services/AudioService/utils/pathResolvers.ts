/** Stored paths are relative to the public directory and must resolve from the site root. */
export async function resolveAudioSource(file: { path?: string | null; url?: string | null }): Promise<string> {
  if (file.path) return `/${file.path.replace(/\\/g, "/").replace(/^\/+/, "").split("/").map(encodeURIComponent).join("/")}`;
  return file.url ?? "";
}
