import { hashContent } from "src/api/notes/vaultStore.js";
import { isCanvas, isNote, textOf } from "src/api/notes/operations/vaultState.js";
import type { HashedVault } from "src/api/notes/operations/verify.js";
import { hashedVault } from "./hashedVault.js";

/** A vault from the bytes of its files, read as the server reads them from the disk. */
export function vaultOf(files: Record<string, string | Buffer>, options: { folders?: string[]; symlinks?: string[] } = {}): HashedVault {
  const bytes = Object.entries(files).map(([path, content]) => [path, Buffer.from(content)] as const).sort(([a], [b]) => (a < b ? -1 : 1));
  const texts = (isKind: (path: string) => boolean) =>
    new Map(bytes.filter(([path]) => isKind(path)).map(([path, content]) => [path, textOf(path, content)]));
  return {
    ...hashedVault(Object.fromEntries(bytes.map(([path]) => [path, ""])), options),
    notes: texts(isNote),
    canvases: texts(isCanvas),
    hashes: new Map(bytes.map(([path, content]) => [path, hashContent(content)])),
  };
}
