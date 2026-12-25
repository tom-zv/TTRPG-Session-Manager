export const ASSET_EXTENSIONS = ["png", "jpg", "jpeg", "gif", "webp", "avif"] as const;
export const MAX_NOTE_BYTES = 1_048_576;
export const MAX_TREE_NOTES = 5000;

const MAX_PATH_LENGTH = 1024;

type AssetExtension = (typeof ASSET_EXTENSIONS)[number];

const CONTENT_TYPES: Record<AssetExtension, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
};

function isAssetExtension(value: string): value is AssetExtension {
  return (ASSET_EXTENSIONS as readonly string[]).includes(value);
}

/** Lower-cased extension after the last "." of the last segment, or "" when there is none. */
function extensionOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
}

/** The rules shared by notes and assets: a safe, vault-relative POSIX path. */
function validateVaultPath(path: string): string | null {
  if (path === "") return "Path must be a non-empty string";
  if (path.length > MAX_PATH_LENGTH) return `Path must be at most ${MAX_PATH_LENGTH} characters`;
  if (path.startsWith("/")) return "Path must be relative to the vault";
  if (path.includes("\\")) return "Path must not contain '\\'";
  if (path.includes("\0")) return "Path must not contain a NUL character";

  for (const segment of path.split("/")) {
    if (segment === "") return "Path must not contain an empty segment";
    if (segment === "..") return "Path must not contain '..'";
    if (segment === ".") return "Path must not contain '.'";
    if (segment.startsWith(".")) return "Path must not contain a segment that starts with '.'";
  }
  return null;
}

/** Whether a file name or path ends as a PDF does. PDFs are no images: ASSET_EXTENSIONS leaves them out. */
export const isPdfPath = (path: string): boolean => extensionOf(path) === "pdf";

/** Returns an error message, or null when `path` is an acceptable vault-relative note path. */
export function validateNotePath(path: unknown): string | null {
  if (typeof path !== "string") return "Path must be a non-empty string";
  const error = validateVaultPath(path);
  if (error) return error;
  if (!path.endsWith(".md")) return "Note path must end in '.md'";
  return null;
}

/** The same rules for a folder, or for a file of any type. */
export function validateFolderPath(path: unknown): string | null {
  return typeof path === "string" ? validateVaultPath(path) : "Path must be a non-empty string";
}

/** Same rules, but the file must end in one of ASSET_EXTENSIONS. */
export function validateAssetPath(path: unknown): string | null {
  if (typeof path !== "string") return "Path must be a non-empty string";
  const error = validateVaultPath(path);
  if (error) return error;
  if (!isAssetExtension(extensionOf(path))) {
    return `Asset path must end in one of: ${ASSET_EXTENSIONS.join(", ")}`;
  }
  return null;
}

/** A file `GET /asset` may serve: an image or a PDF. */
export function validateServedPath(path: unknown): string | null {
  return typeof path === "string" && isPdfPath(path) ? validateVaultPath(path) : validateAssetPath(path);
}

export function assetContentType(path: string): string {
  if (isPdfPath(path)) return "application/pdf";
  const extension = extensionOf(path);
  return isAssetExtension(extension) ? CONTENT_TYPES[extension] : "application/octet-stream";
}
